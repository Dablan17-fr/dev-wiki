from __future__ import annotations

import json
import signal
import subprocess
import sys
import time

from wiki_gen_utils import (
    BASE_DIR,
    atomic_write_json,
    generate_card,
    propose_topics,
)

FICHES_PATH = BASE_DIR / "data" / "fiches.json"       # Lecture seule (référence)
OUTPUT_PATH = BASE_DIR / "data" / "fiches_nuit.json"  # Écriture isolée
BATCH_SIZE = 10

STOP_REQUESTED = False


def _handle_sigterm(signum, frame) -> None:
    """Permet un arrêt propre sous Linux (NUC) depuis le bouton Arrêter du web."""
    global STOP_REQUESTED
    STOP_REQUESTED = True


if hasattr(signal, "SIGTERM"):
    signal.signal(signal.SIGTERM, _handle_sigterm)


def main() -> None:
    target_total = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    if not FICHES_PATH.exists():
        print(f"[ERREUR] Fichier de référence introuvable : {FICHES_PATH}")
        sys.exit(1)

    base_fiches = json.loads(FICHES_PATH.read_text(encoding="utf-8"))
    new_fiches = json.loads(OUTPUT_PATH.read_text(encoding="utf-8")) if OUTPUT_PATH.exists() else []
    all_fiches = base_fiches + new_fiches
    existing_ids = {c["id"] for c in all_fiches}

    print(f"[INFO] Référence : {len(base_fiches)} | Déjà en nuit : {len(new_fiches)} | Objectif : +{target_total}")

    added_total = 0
    empty_batches = 0

    try:
        while added_total < target_total and not STOP_REQUESTED:
            batch_count = min(BATCH_SIZE, target_total - added_total)
            print(f"\n=== Lot ({added_total}/{target_total}) : demande de {batch_count} sujets ===")

            try:
                topics = propose_topics(all_fiches, batch_count)
            except Exception as err:
                print(f"[ERREUR] propose_topics : {err}")
                empty_batches += 1
                if empty_batches >= 3:
                    break
                time.sleep(10)
                continue

            if not topics:
                empty_batches += 1
                print(f"[WARN] Lot vide ({empty_batches}/3)")
                if empty_batches >= 3:
                    print("[STOP] Trop de lots vides consécutifs, arrêt propre.")
                    break
                time.sleep(5)
                continue

            empty_batches = 0
            for i, topic in enumerate(topics, start=1):
                if STOP_REQUESTED:
                    print("\n[STOP] Arrêt demandé : progression sauvegardée.")
                    break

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
                    new_fiches.append(card)
                    all_fiches.append(card)
                    existing_ids.add(card["id"])
                    atomic_write_json(OUTPUT_PATH, new_fiches)
                    added_total += 1
                    print(f"OK ({time.perf_counter() - t0:.1f}s) [Total nuit: {len(new_fiches)}]")
                elif last_err:
                    print(f"ÉCHEC ({last_err})")
                else:
                    print("IGNORÉE (invalide ou doublon)")

            if not STOP_REQUESTED:
                time.sleep(5)
    except KeyboardInterrupt:
        print("\n[STOP] Arrêt manuel (Ctrl+C) : progression sauvegardée.")

    print(f"\nTerminé : {added_total} fiches ajoutées dans {OUTPUT_PATH} (total : {len(new_fiches)}).")
    clean_script = BASE_DIR / "clean_fiches.py"
    if clean_script.exists():
        print("\n--- Audit automatique (clean_fiches.py --file data/fiches_nuit.json --audit) ---")
        subprocess.run(
            [sys.executable, str(clean_script), "--file", "data/fiches_nuit.json", "--audit"],
            cwd=str(BASE_DIR),
            check=False,
        )


if __name__ == "__main__":
    main()