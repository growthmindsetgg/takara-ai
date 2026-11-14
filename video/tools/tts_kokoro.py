"""Voice-over with Kokoro-82M (Apache-2.0, offline ONNX) using an Indian male voice.

Usage (repo root): video/.kvenv/Scripts/python -I video/tools/tts_kokoro.py [voice] [speed]
Writes video/audio/<line>.mp3 and <line>.words.json (word timings estimated from the audio:
speech span found by energy, words spread by length with extra weight at punctuation).
Model files (not committed): video/kokoro/kokoro-v1.0.onnx, video/kokoro/voices-v1.0.bin
"""
import json, pathlib, subprocess, sys, wave
import numpy as np
from kokoro_onnx import Kokoro

ROOT = pathlib.Path(__file__).resolve().parents[2]
V = ROOT / "video"
FF = V / ".venv" / "Lib" / "site-packages" / "imageio_ffmpeg" / "binaries" / "ffmpeg-win-x86_64-v7.1.exe"
N = json.loads((V / "narration.json").read_text(encoding="utf8"))
voice = sys.argv[1] if len(sys.argv) > 1 else "hm_omega"
speed = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
k = Kokoro(str(V / "kokoro" / "kokoro-v1.0.onnx"), str(V / "kokoro" / "voices-v1.0.bin"))


def speech_span(x, sr):
    frame = int(sr * 0.02)
    e = np.array([np.sqrt(np.mean(x[i:i + frame] ** 2)) for i in range(0, len(x) - frame, frame)])
    th = max(e.max() * 0.04, 1e-4)
    idx = np.where(e > th)[0]
    return (idx[0] * frame / sr, (idx[-1] + 1) * frame / sr) if len(idx) else (0, len(x) / sr)


for line in N["lines"]:
    text = line["text"]
    x, sr = k.create(text, voice=voice, speed=speed, lang="en-us")
    x = np.asarray(x, dtype=np.float32)
    wav = V / "audio" / f"{line['id']}.wav"
    with wave.open(str(wav), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())
    subprocess.run([str(FF), "-hide_banner", "-loglevel", "error", "-y", "-i", str(wav), "-b:a", "192k", str(V / "audio" / f"{line['id']}.mp3")], check=True)
    wav.unlink()
    a, b = speech_span(x, sr)
    toks = text.split()
    weights = [len(t.strip(".,?!:;")) + 2 + (5 if t[-1] in ".?!" else 3 if t[-1] in ",:;" else 0) for t in toks]
    total = sum(weights)
    t, words = a, []
    for tok, wt in zip(toks, weights):
        d = (b - a) * wt / total
        pause = 5 if tok[-1] in ".?!" else 3 if tok[-1] in ",:;" else 0
        speak = d * (wt - pause) / wt
        words.append({"t": round(t, 3), "d": round(speak, 3), "w": tok.strip(".,?!:;")})
        t += d
    (V / "audio" / f"{line['id']}.words.json").write_text(json.dumps(words, indent=0), encoding="utf8")
    print(line["id"], f"{b:.2f}s")
