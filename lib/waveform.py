import json
import math
import struct
import subprocess
from pathlib import Path

_LOG_SCALE = math.log1p(9)  # log1p(v * 9) / _LOG_SCALE maps [0,1] -> [0,1] with compression

_RESAMPLE_HZ = 100   # low rate — ample resolution for any display width, low memory
_NUM_PEAKS   = 1000


def _find_media_file(media_dir: Path, media_id: str) -> Path | None:
    matches = list(media_dir.glob(f"{media_id}.*"))
    return matches[0] if matches else None


def _extract_peaks(path: Path) -> list[float]:
    result = subprocess.run(
        ['ffmpeg', '-i', str(path), '-ac', '1',
         '-af', f'aresample={_RESAMPLE_HZ}', '-f', 'f32le', '-vn', 'pipe:1'],
        capture_output=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode(errors='replace').splitlines()[-1])
    count = len(result.stdout) // 4
    if count == 0:
        return []
    samples    = struct.unpack(f'{count}f', result.stdout)
    chunk_size = max(1, count // _NUM_PEAKS)
    peaks: list[float] = []
    for i in range(0, count, chunk_size):
        chunk = samples[i:i + chunk_size]
        v = max(abs(s) for s in chunk)
        peaks.append(round(math.log1p(v * 9) / _LOG_SCALE, 4))
    return peaks[:_NUM_PEAKS]


def load_waveform(media_id: str, data_dir: Path) -> list[float] | None:
    path = data_dir / 'waveforms' / f"{media_id}.json"
    if not path.exists():
        return None
    with open(path, encoding='utf-8') as f:
        return json.load(f)  # type: ignore[no-any-return]


def save_waveform(peaks: list[float], media_id: str, data_dir: Path) -> None:
    path = data_dir / 'waveforms' / f"{media_id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(peaks, f)


def get_or_generate(media_id: str, data_dir: Path) -> list[float] | None:
    cached = load_waveform(media_id, data_dir)
    if cached is not None:
        return cached
    audio_file = _find_media_file(data_dir / 'media', media_id)
    if audio_file is None:
        return None
    peaks = _extract_peaks(audio_file)
    save_waveform(peaks, media_id, data_dir)
    return peaks
