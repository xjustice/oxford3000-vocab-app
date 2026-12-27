#!/usr/bin/env python3
"""
Build a 100% MIT-licensed English-Korean CEFR vocabulary dataset (A1–C1) from:
1. dnizfor/vocabulary-flashcard-dataset (MIT License, Copyright (c) 2026 Dnizfor)
   - words, CEFR levels (A1–C1), parts of speech, independently authored English definitions, Korean translations
2. open-dict-data/ipa-dict (MIT License, Copyright (c) 2016 dohliam)
   - US and UK IPA phonetic transcriptions (en_US.txt, en_UK.txt)

No copyrighted third-party dictionary text or audio recordings are included.
"""

import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

CEFR_ORDER = {"A1": 1, "A2": 2, "B1": 3, "B2": 4, "C1": 5, "C2": 6}

POS_KO = {
    "noun": "명사",
    "verb": "동사",
    "adjective": "형용사",
    "adverb": "부사",
    "preposition": "전치사",
    "conjunction": "접속사",
    "pronoun": "대명사",
    "determiner": "한정사",
    "exclamation": "감탄사",
    "modal verb": "조동사",
    "auxiliary verb": "조동사",
    "number": "수사",
    "article": "관사",
    "phrasal verb": "구동사",
    "idiom": "관용구",
}


def fetch_text(url: str, timeout: int = 25) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "CoreVocabApp/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def load_ipa_dict(filename: str) -> dict[str, str]:
    url = f"https://raw.githubusercontent.com/open-dict-data/ipa-dict/master/data/{filename}"
    raw = fetch_text(url)
    mapping = {}
    for line in raw.splitlines():
        if "\t" not in line:
            continue
        word, ipa = line.split("\t", 1)
        key = word.strip().lower()
        first_ipa = ipa.split(",")[0].strip()
        if key and first_ipa and key not in mapping:
            mapping[key] = first_ipa
    return mapping


def main():
    print("1) Fetching dnizfor/vocabulary-flashcard-dataset (MIT)...")
    raw_dniz = fetch_text(
        "https://raw.githubusercontent.com/dnizfor/vocabulary-flashcard-dataset/main/data/data.json"
    )
    entries = json.loads(raw_dniz)
    print(f"   Loaded {len(entries)} entries.")

    print("2) Fetching open-dict-data/ipa-dict en_US.txt & en_UK.txt (MIT)...")
    ipa_us = load_ipa_dict("en_US.txt")
    ipa_uk = load_ipa_dict("en_UK.txt")
    print(f"   IPA entries: US={len(ipa_us)}, UK={len(ipa_uk)}")

    # Merge duplicate headwords cleanly while keeping easiest CEFR level & distinct POS/meanings
    merged = {}
    for item in entries:
        word = (item.get("word") or "").strip()
        if not word:
            continue
        key = word.lower()
        cefr = (item.get("level") or "A1").strip().upper()
        if cefr not in CEFR_ORDER:
            cefr = "B1"
        pos = (item.get("type") or "").strip().lower()
        en_def = re.sub(r"\s+", " ", (item.get("mean") or "")).strip()
        ko = next(
            (
                re.sub(r"\s+", " ", (t.get("translation") or "")).strip()
                for t in item.get("translations", [])
                if t.get("language") == "ko"
            ),
            "",
        )
        if not ko:
            continue

        if key not in merged:
            merged[key] = {
                "word": word,
                "cefr": cefr,
                "posList": [pos] if pos else [],
                "koList": [ko],
                "enDef": en_def,
                "ipaUs": ipa_us.get(key, ""),
                "ipaUk": ipa_uk.get(key, ""),
            }
        else:
            rec = merged[key]
            if CEFR_ORDER[cefr] < CEFR_ORDER[rec["cefr"]]:
                rec["cefr"] = cefr
            if pos and pos not in rec["posList"]:
                rec["posList"].append(pos)
            if ko and ko not in rec["koList"] and len(rec["koList"]) < 3:
                rec["koList"].append(ko)
            if en_def and not rec["enDef"]:
                rec["enDef"] = en_def

    records = []
    for rec in merged.values():
        pos_en = ", ".join(rec["posList"][:2])
        pos_ko = ", ".join(POS_KO.get(p, p) for p in rec["posList"][:2])
        records.append(
            {
                "id": 0,
                "word": rec["word"],
                "cefr": rec["cefr"],
                "pos": pos_en,
                "posKo": pos_ko,
                "ipaUs": rec["ipaUs"],
                "ipaUk": rec["ipaUk"],
                "ko": ", ".join(rec["koList"]),
                "enDef": rec["enDef"],
            }
        )

    records.sort(key=lambda r: (CEFR_ORDER.get(r["cefr"], 9), r["word"].lower()))
    for idx, r in enumerate(records, 1):
        r["id"] = idx

    cefr_counts = {}
    ipa_matched = 0
    for r in records:
        cefr_counts[r["cefr"]] = cefr_counts.get(r["cefr"], 0) + 1
        if r["ipaUs"]:
            ipa_matched += 1

    out_path = DATA_DIR / "oxford3000.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(records, f, ensure_ascii=False, separators=(",", ":"))

    print(f"\nDONE! Saved {len(records)} MIT-licensed words to {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")
    print("CEFR breakdown:", cefr_counts)
    print(f"US IPA matched: {ipa_matched} / {len(records)}")


if __name__ == "__main__":
    main()
