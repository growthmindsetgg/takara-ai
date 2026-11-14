"""Generate the voice-over, one MP3 per narration line, plus word timings for captions.

Usage (from the repo root): video/.venv/Scripts/python -I video/tools/tts.py [voice] [rate] [outdir]
Uses Microsoft Edge neural TTS through the edge-tts package (pinned 7.3.1).
"""
import asyncio, json, sys, pathlib
import edge_tts

ROOT = pathlib.Path(__file__).resolve().parents[2]
N = json.loads((ROOT / "video" / "narration.json").read_text(encoding="utf8"))
voice = sys.argv[1] if len(sys.argv) > 1 else N["voice"]
rate = sys.argv[2] if len(sys.argv) > 2 else N["rate"]
out = ROOT / "video" / (sys.argv[3] if len(sys.argv) > 3 else "audio")
out.mkdir(parents=True, exist_ok=True)


async def one(line):
    c = edge_tts.Communicate(line["text"], voice, rate=rate, pitch=N.get("pitch", "+0Hz"), boundary="WordBoundary")
    words, audio = [], bytearray()
    async for ch in c.stream():
        if ch["type"] == "audio":
            audio += ch["data"]
        elif ch["type"] == "WordBoundary":
            words.append({"t": ch["offset"] / 1e7, "d": ch["duration"] / 1e7, "w": ch["text"]})
    (out / f"{line['id']}.mp3").write_bytes(bytes(audio))
    (out / f"{line['id']}.words.json").write_text(json.dumps(words, indent=0), encoding="utf8")
    print(line["id"], f"{words[-1]['t'] + words[-1]['d']:.2f}s" if words else "?")


async def main():
    only = set(filter(None, __import__("os").environ.get("ONLY", "").split(",")))
    for line in N["lines"]:
        if not only or line["id"] in only:
            await one(line)

asyncio.run(main())
