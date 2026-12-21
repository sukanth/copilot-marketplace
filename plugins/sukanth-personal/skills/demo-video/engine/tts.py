"""Synthesize every storyboard beat with Azure AI Speech, trim silence, and verify it with speech-to-text.

python engine/tts.py <project> [beat ids...] [--no-stt] [--placeholder | --draft-voice]

Configuration comes from environment variables, never from files:
  SPEECH_ENDPOINT  custom-domain endpoint, for example https://<resource>.cognitiveservices.azure.com
  SPEECH_REGION    region such as eastus, used when SPEECH_ENDPOINT is not set (needs SPEECH_KEY)
  SPEECH_KEY       resource key; without it, a Microsoft Entra ID token comes from `az account get-access-token`
--placeholder writes silent clips timed at 145 words per minute, for drafts without a speech service.
--draft-voice uses the operating system's voice (macOS say, Windows SAPI, Linux espeak-ng) for an audible draft; nothing
leaves the machine. Both are drafts: QA requires the Azure house voice for the final cut.
Writes audio/cache/<hash>.wav (raw), audio/cache/<hash>.trim.wav (trimmed) and audio/manifest.json.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import wave
from xml.sax.saxutils import escape

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import load_storyboard, project_dir, read_json, tool, write_json  # noqa: E402

PROJECT = project_dir()
SB = load_storyboard(PROJECT)
VOICE_CFG = SB.get("voice", {})
VOICE = VOICE_CFG.get("name", "en-US-AndrewMultilingualNeural")
RATE = VOICE_CFG.get("rate", "+7%")
LANG = VOICE_CFG.get("language", "en-US")
CACHE = os.path.join(PROJECT, "audio", "cache")
MANIFEST = os.path.join(PROJECT, "audio", "manifest.json")
SR = 48000
WPS = 145 / 60
MIN_INTERVAL = float(os.environ.get("SPEECH_MIN_INTERVAL", "3.2"))
_last_call = [0.0]
_token = {"value": None, "at": 0.0}


def ssml_subs():
    """Pronunciation rules from storyboard voice.pronunciations: {text, ipa | alias | spell}."""
    subs = []
    for p in VOICE_CFG.get("pronunciations", []):
        t = escape(p["text"])
        if p.get("ipa"):
            subs.append((t, f'<phoneme alphabet="ipa" ph="{escape(p["ipa"])}">{t}</phoneme>'))
        elif p.get("alias"):
            subs.append((t, f'<sub alias="{escape(p["alias"])}">{t}</sub>'))
        elif p.get("spell"):
            subs.append((t, f'<say-as interpret-as="characters">{t}</say-as>'))
    return sorted(subs, key=lambda s: -len(s[0]))


SUBS = ssml_subs()


def spoken(text):
    """The words the voice is asked to say: aliases replace the written form and spelled terms become letters."""
    for p in VOICE_CFG.get("pronunciations", []):
        say = p.get("alias") or (" ".join(p["text"]) if p.get("spell") else None)
        if say:
            text = re.sub(rf"(?<![\w-]){re.escape(p['text'])}(?![\w-])", say, text)
    return text


def ssml_for(text):
    body = escape(text)
    for word, repl in SUBS:
        body = re.sub(rf"(?<![\w-]){re.escape(word)}(?![\w-])", repl, body)
    return (f"<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='{LANG}'>"
            f"<voice name='{VOICE}'><prosody rate='{RATE}'>{body}</prosody></voice></speak>")


def endpoints():
    ep = os.environ.get("SPEECH_ENDPOINT", "").rstrip("/")
    region = os.environ.get("SPEECH_REGION", "")
    stt_q = f"?language={LANG}&format=detailed"
    if ep:
        return f"{ep}/tts/cognitiveservices/v1", f"{ep}/stt/speech/recognition/conversation/cognitiveservices/v1{stt_q}"
    if region:
        if not os.environ.get("SPEECH_KEY"):
            sys.exit("SPEECH_REGION needs SPEECH_KEY. For Entra ID sign-in, set SPEECH_ENDPOINT to the resource's custom domain.")
        return (f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
                f"https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1{stt_q}")
    sys.exit("Set SPEECH_ENDPOINT (or SPEECH_REGION with SPEECH_KEY) for Azure AI Speech, or run with --placeholder for a draft.")


def auth_header():
    key = os.environ.get("SPEECH_KEY")
    if key:
        return {"Ocp-Apim-Subscription-Key": key}
    if not _token["value"] or time.time() - _token["at"] > 2400:
        az = tool("az", "Install the Azure CLI and sign in, or set SPEECH_KEY.")
        _token["value"] = subprocess.check_output(
            [az, "account", "get-access-token", "--resource", "https://cognitiveservices.azure.com", "--query", "accessToken", "-o", "tsv"],
            text=True).strip()
        _token["at"] = time.time()
    return {"Authorization": f"Bearer {_token['value']}"}


def post(url, data, headers, attempts=5):
    for i in range(attempts):
        wait = MIN_INTERVAL - (time.time() - _last_call[0])
        if wait > 0:
            time.sleep(wait)
        _last_call[0] = time.time()
        req = urllib.request.Request(url, data=data, headers={**auth_header(), **headers}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503) and i < attempts - 1:
                time.sleep(float(e.headers.get("Retry-After", 0) or 0) or 5 * (i + 1))
                continue
            raise RuntimeError(f"Speech service returned HTTP {e.code}: {e.read()[:300]!r}")
    raise RuntimeError("unreachable")


def read_wav(path):
    with wave.open(path) as w:
        return w.getframerate(), np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)


def write_wav(path, rate, data):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(data.astype(np.int16).tobytes())


def trim(raw_path, out_path):
    """Cut leading and trailing silence (−48 dBFS in 10 ms windows), keeping 30 ms before and 80 ms after speech."""
    rate, x = read_wav(raw_path)
    win = int(rate * 0.01)
    env = np.array([np.abs(x[i:i + win]).max() for i in range(0, len(x), win)])
    on = np.where(env > 0.004 * 32768)[0]
    if not len(on):
        raise RuntimeError(f"{raw_path} is silent")
    start = max(0, (on[0] * win) - int(rate * 0.03))
    end = min(len(x), (on[-1] + 1) * win + int(rate * 0.08))
    write_wav(out_path, rate, x[start:end])
    return (end - start) / rate


def synth(text, tts_url):
    ssml = ssml_for(text)
    key = hashlib.sha1(f"{VOICE}|{RATE}|{ssml}".encode()).hexdigest()[:16]
    raw, trimmed = os.path.join(CACHE, f"{key}.wav"), os.path.join(CACHE, f"{key}.trim.wav")
    if not os.path.exists(raw):
        audio = post(tts_url, ssml.encode(), {"Content-Type": "application/ssml+xml",
                                              "X-Microsoft-OutputFormat": "riff-48khz-16bit-mono-pcm",
                                              "User-Agent": "demo-video-skill"})
        with open(raw, "wb") as f:
            f.write(audio)
    return key, trimmed, trim(raw, trimmed)


def os_voice(text):
    """A draft clip in the operating system's own voice, trimmed like the real narration."""
    say = spoken(text)
    key = "os-" + hashlib.sha1(say.encode()).hexdigest()[:12]
    raw, wav, path = (os.path.join(CACHE, f"{key}.{x}") for x in ("raw", "48k.wav", "trim.wav"))
    if not os.path.exists(path):
        if sys.platform == "darwin":
            subprocess.run([tool("say"), "-r", "165", "-o", raw + ".aiff", say], check=True)
            raw += ".aiff"
        elif os.name == "nt":
            ps = ("Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                  f"$s.SetOutputToWaveFile('{raw}.wav'); $s.Speak([Console]::In.ReadToEnd()); $s.Dispose()")
            subprocess.run([tool("powershell"), "-NoProfile", "-Command", ps], input=say, text=True, check=True)
            raw += ".wav"
        else:
            exe = shutil.which("espeak-ng") or tool("espeak", "Install espeak-ng for --draft-voice, or use --placeholder.")
            subprocess.run([exe, "-s", "165", "-w", raw + ".wav", say], check=True)
            raw += ".wav"
        subprocess.run([tool("ffmpeg"), "-y", "-loglevel", "error", "-i", raw, "-ar", str(SR), "-ac", "1", "-sample_fmt", "s16", wav], check=True)
        trim(wav, path)
    rate, x = read_wav(path)
    return key, path, round(len(x) / rate, 3)


def placeholder(text):
    words = len(text.split())
    dur = max(0.8, words / WPS)
    key = "ph-" + hashlib.sha1(f"{dur:.3f}".encode()).hexdigest()[:12]
    path = os.path.join(CACHE, f"{key}.trim.wav")
    if not os.path.exists(path):
        write_wav(path, SR, np.zeros(int(dur * SR), np.int16))
    return key, path, round(dur, 3)


NUMBERS = {str(i): w for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen "
                                             "fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())}


def norm(s, join_hyphens=False):
    """Words for comparison: case, punctuation, thousands separators, %, small numbers and hyphenation normalized."""
    s = s.lower().replace("’", "'")
    s = re.sub(r"(?<=\d),(?=\d{3})", "", s).replace("%", " percent")
    s = re.sub(r"(?<=\w)-(?=\w)", "" if join_hyphens else " ", s)
    s = re.sub(r"[^a-z0-9' ]+", " ", s)
    return [NUMBERS.get(w, w) for w in s.split()]


def wer(ref, hyp):
    """Word error rate of hyp against ref; hyphenated words may be heard as one word or two."""
    return min(_wer(norm(ref), norm(hyp)), _wer(norm(ref, True), norm(hyp, True)))


def _wer(r, h):
    d = np.zeros((len(r) + 1, len(h) + 1), dtype=int)
    d[:, 0] = range(len(r) + 1)
    d[0, :] = range(len(h) + 1)
    for i in range(1, len(r) + 1):
        for j in range(1, len(h) + 1):
            d[i, j] = min(d[i - 1, j] + 1, d[i, j - 1] + 1, d[i - 1, j - 1] + (r[i - 1] != h[j - 1]))
    return d[len(r), len(h)] / max(1, len(r))


def stt(path, key, stt_url):
    cached = os.path.join(CACHE, f"{key}.stt.json")
    if os.path.exists(cached):
        return read_json(cached)
    pcm16 = os.path.join(CACHE, f"{key}.16k.wav")
    subprocess.run([tool("ffmpeg"), "-y", "-loglevel", "error", "-i", path, "-ar", "16000", "-ac", "1", pcm16], check=True)
    with open(pcm16, "rb") as f:
        body = post(stt_url, f.read(), {"Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000"})
    result = json.loads(body)
    write_json(cached, result)
    return result


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--") and os.path.abspath(a) != PROJECT]
    local = "--draft-voice" in sys.argv
    draft = "--placeholder" in sys.argv or local
    do_stt = "--no-stt" not in sys.argv and not draft
    os.makedirs(CACHE, exist_ok=True)
    tts_url, stt_url = (None, None) if draft else endpoints()
    manifest = read_json(MANIFEST, default={})
    ids = [b["id"] for sc in SB["scenes"] for b in sc["beats"]]
    manifest = {k: v for k, v in manifest.items() if k in ids}
    flagged = []
    for sc in SB["scenes"]:
        for beat in sc["beats"]:
            if args and beat["id"] not in args:
                continue
            if local:
                key, path, duration = os_voice(beat["text"])
            elif draft:
                key, path, duration = placeholder(beat["text"])
            else:
                key, path, duration = synth(beat["text"], tts_url)
            entry = {"key": key, "path": os.path.relpath(path, PROJECT).replace(os.sep, "/"), "duration": round(duration, 3), "text": beat["text"]}
            if draft:
                entry["placeholder"] = True
                entry["draft"] = "os voice" if local else "silent"
            elif do_stt:
                res = stt(path, key, stt_url)
                best = (res.get("NBest") or [{}])[0]
                entry["transcript"] = res.get("DisplayText", "")
                entry["wer"] = round(wer(spoken(beat["text"]), best.get("ITN") or res.get("DisplayText") or ""), 3)
                if entry["wer"] > 0.12:
                    flagged.append(beat["id"])
            manifest[beat["id"]] = entry
            flag = "  <-- check pronunciation" if entry.get("wer", 0) > 0.12 else ""
            print(f"{beat['id']:8s} {duration:6.2f}s wer={entry.get('wer', '-')}{flag}", flush=True)
            write_json(MANIFEST, manifest)
    total = sum(v["duration"] for v in manifest.values())
    missing = [i for i in ids if i not in manifest]
    print(f"beats={len(manifest)}/{len(ids)} narration={total:.1f}s ({total / 60:.1f} min)" + (" [draft voice]" if local else " [placeholder]" if draft else ""))
    if missing:
        print("not synthesized yet:", ", ".join(missing))
    if flagged:
        print("word error rate above 12% (listen, then fix the text or add a pronunciation):", ", ".join(flagged))


if __name__ == "__main__":
    main()
