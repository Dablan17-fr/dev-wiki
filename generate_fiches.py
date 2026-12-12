from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from datetime import datetime

from wiki_gen_utils import (
    BASE_DIR,
    atomic_write_json,
    generate_card,
    propose_topics,
)

FICHES_PATH = BASE_DIR / "data" / "fiches.json"
BACKUPS_DIR = BASE_DIR / "data" / "backups"


def main() -> None:
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 10
    if not FICHES_PATH.exists():
        print(f"[ERREUR] Fichier introuvable : {FICHES_PATH}")
        sys.exit(1)

    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_path = BACKUPS_DIR / f"fiches-{stamp}-pre-gen.json"
    shutil.copy2(FICHES_PATH, backup_path)
    print(f"[OK] Sauvegarde créée : {backup_path}")

    fiches = json.loads(FICHES_PATH.read_text(encoding="utf-8"))
    existing_ids = {c["id"] for c in fiches}
    print(f"[INFO] {len(fiches)} fiches existantes. Recherche de {count} nouveaux sujets...")

    try:
        topics = propose_topics(fiches, count)
    except Exception as err:
        print(f"[ERREUR] Échec lors de la génération des sujets : {err}")
        sys.exit(1)

    print(f"[OK] {len(topics)} nouveaux sujets retenus. Début de la génération...\n")

    added = 0
    for i, topic in enumerate(topics, start=1):
        t0 = time.perf_counter()
        print(f"[{i}/{len(topics)}] {topic['id']} ({topic['lang']})...", end=" ", flush=True)
        card = None
        last_err = None
        for _ in range(2):
            try:
                card = generate_card(topic)
                if card:
                    break
            except Exception as err:
                last_err = err

        if card and card["id"] not in existing_ids:
            fiches.append(card)
            existing_ids.add(card["id"])
            atomic_write_json(FICHES_PATH, fiches)
            added += 1
            print(f"OK ({time.perf_counter() - t0:.1f}s)")
        elif last_err:
            print(f"ÉCHEC ({last_err})")
        else:
            print("IGNORÉE (invalide ou doublon)")

    print(f"\nTerminé : {added} fiches ajoutées. Total dans {FICHES_PATH} : {len(fiches)}.")
    clean_script = BASE_DIR / "clean_fiches.py"
    if clean_script.exists():
        print("\n--- Audit automatique (clean_fiches.py --audit) ---")
        subprocess.run([sys.executable, str(clean_script), "--audit"], cwd=str(BASE_DIR), check=False)


if __name__ == "__main__":
    main()