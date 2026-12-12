from __future__ import annotations

import argparse
import html
import json
import shutil
from datetime import datetime
from pathlib import Path

from wiki_gen_utils import (
    BASE_DIR,
    atomic_write_json,
    normalize_tokens,
    validate_card_content,
)

DEFAULT_FICHES_PATH = BASE_DIR / "data" / "fiches.json"
BACKUPS_DIR = BASE_DIR / "data" / "backups"

# Fiches JSON volontairement pédagogiques contenant des commentaires explicatifs
PEDAGOGICAL_NON_STRICT_JSON_IDS = {
    "json-common-errors",
    "json-vs-js-object",
    "json-lines-ndjson",
    "json-parsing-jsonpath",
}

# Doublons et fiches hors-sujet identifiés lors de l'audit complet
AUDIT_DUPLICATE_IDS_TO_REMOVE = {
    # HTML doublons
    "html-dialog-modal",
    "html-popover-api",
    "html-picture-source",
    "html-semantic-table",
    "html-form-validation",
    "html-form-validation-custom-messages",
    "html-semantic-form-elements",
    "html-accessibility-landmarks",
    "html-structured-markup-for-seo",
    "html-semantic-navigation",
    "html-semantic-elements-seo",
    "html-structure-responsive-design",
    "html-semantic-aside",
    "html-time-abbr",
    "html-semantic-time-element",
    "html-form-autocomplete-off",
    "html-media-audio-elements",
    "html-embed-responsive-video",
    "html-semantic-video-audio",
    "html-embed-responsive-audio",
    "html-meta-theme-color-custom",
    # CSS doublons ou hors-sujet (clip-path sans clip-path)
    "css-position-sticky",
    "css-clamp-fluid-typography",
    "css-has-parent-selector",
    "css-custom-properties-dark-mode",
    "css-animation-keyframes",
    "css-keyframes-reduced-motion-off",
    "css-grid-fr-units-responsive",
    "css-grid-template-columns-auto-fit",
    "css-grid-template-columns-responsive",
    "css-text-transformations-language-specific",
    "css-text-transformations-capitalize",
    "css-text-transformations-advanced",
    "css-text-decoration-line-through",
    "css-clip-path-polygon",
    "css-clip-path-heart",
    "css-clip-path-custom-shapes",
    "css-container-query-breakpoints",
    # JS doublons
    "js-formdata-read",
    "js-localstorage-json",
    "js-debounce-input",
    "js-set-map",
    "js-fetch-api-timeout",
    "js-fetch-api-retries",
    "js-object-deep-clone",
    "js-async-functions",
    "js-promise-async-await",
    "js-array-reduce-accumulator",
    "js-array-reduce-group-by-date",
    "js-fetch-api-with-headers",
    "js-fetch-api-credentials",
    # Python doublons ou cassés redondants
    "py-json-read-write-files",
    "py-json-pretty-print",
    "py-datetime-strftime-parse",
    "py-datetime-timedelta",
    "py-generators-context-manager",
    "py-typed-dictionaries-dataclasses",
    "py-pathlib-create-directory",
    "py-logging-to-file",
    "py-logging-formatter",
    "py-logging-with-context",
    # JSON doublons
    "json-api-documentation-openapi-examples",
    "json-api-pagination",
    "json-geojson-properties",
    "json-api-error-handling",
    "json-webhooks-signature",
}

# Correctifs ciblés sur les fiches conservées qui avaient un bug de code ou d'aperçu
AUDIT_CARD_PATCHES: dict[str, dict[str, str]] = {
    "py-asyncio-streams": {
        "code": (
            "import asyncio\n\n"
            "async def handle_client(reader, writer):\n"
            "    # Lecture asynchrone des données envoyées par le client\n"
            "    data = await reader.read(100)\n"
            "    message = data.decode('utf-8')\n"
            "    addr = writer.get_extra_info('peername')\n"
            "    print(f'Reçu {message} depuis {addr}')\n\n"
            "    # Envoi de la réponse\n"
            "    writer.write(f'Echo: {message}'.encode('utf-8'))\n"
            "    await writer.drain()\n\n"
            "    # Fermeture propre de la connexion\n"
            "    writer.close()\n"
            "    await writer.wait_closed()\n\n"
            "async def main():\n"
            "    server = await asyncio.start_server(handle_client, '127.0.0.1', 8888)\n"
            "    async with server:\n"
            "        await server.serve_forever()\n\n"
            "if __name__ == '__main__':\n"
            "    asyncio.run(main())"
        ),
    },
    "py-asyncio-timeouts": {
        "code": (
            "import asyncio\n\n"
            "async def long_running_task(duration: float) -> str:\n"
            "    # Simule une tâche lente\n"
            "    await asyncio.sleep(duration)\n"
            "    return f'Terminé après {duration}s'\n\n"
            "async def main() -> None:\n"
            "    try:\n"
            "        result = await asyncio.wait_for(long_running_task(5), timeout=3)\n"
            "        print(result)\n"
            "    except asyncio.TimeoutError:\n"
            "        print('Délai dépassé : tâche annulée.')\n\n"
            "if __name__ == '__main__':\n"
            "    asyncio.run(main())"
        ),
    },
    "py-asyncio-task-cancellation": {
        "code": (
            "import asyncio\n\n"
            "async def cancel_task(task: asyncio.Task) -> None:\n"
            "    # Demande l'annulation et attend la sortie propre de la tâche\n"
            "    if not task.done():\n"
            "        task.cancel()\n"
            "        try:\n"
            "            await task\n"
            "        except asyncio.CancelledError:\n"
            "            print('Tâche annulée proprement.')\n\n"
            "async def long_running_task(duration: float) -> None:\n"
            "    try:\n"
            "        await asyncio.sleep(duration)\n"
            "    except asyncio.CancelledError:\n"
            "        print('Nettoyage avant arrêt de la tâche.')\n"
            "        raise\n\n"
            "async def main() -> None:\n"
            "    task = asyncio.create_task(long_running_task(10))\n"
            "    await asyncio.sleep(2)\n"
            "    await cancel_task(task)\n\n"
            "if __name__ == '__main__':\n"
            "    asyncio.run(main())"
        ),
    },
    "js-template-literals-backticks": {
        "code": (
            "// Interpolation simple\n"
            "const userName = 'Alice';\n"
            "const greeting = `Bonjour, ${userName} !`;\n"
            "console.log(greeting);\n\n"
            "// Chaîne multi-lignes\n"
            "const multiLine = `Ligne 1\nLigne 2`;\n\n"
            "// Tagged template pour formater les valeurs injectées\n"
            "function highlight(strings, ...values) {\n"
            "  return strings.reduce((acc, part, idx) => {\n"
            "    return acc + part + (values[idx] !== undefined ? `[${values[idx]}]` : '');\n"
            "  }, '');\n"
            "}\n\n"
            "console.log(highlight`Utilisateur actif : ${userName}`);"
        ),
    },
    "js-localstorage-encryption": {
        "code": (
            "// Chiffrement AES-GCM côté client (ne remplace jamais une sécurité serveur)\n"
            "async function encryptToStorage(storageKey, plainText, cryptoKey) {\n"
            "  const iv = crypto.getRandomValues(new Uint8Array(12));\n"
            "  const encoded = new TextEncoder().encode(plainText);\n"
            "  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, encoded);\n"
            "  // Convertit les octets en tableaux d'entiers sérialisables en JSON\n"
            "  const payload = {\n"
            "    iv: Array.from(iv),\n"
            "    data: Array.from(new Uint8Array(cipherBuf)),\n"
            "  };\n"
            "  localStorage.setItem(storageKey, JSON.stringify(payload));\n"
            "}\n\n"
            "async function decryptFromStorage(storageKey, cryptoKey) {\n"
            "  const raw = localStorage.getItem(storageKey);\n"
            "  if (!raw) return null;\n"
            "  const { iv, data } = JSON.parse(raw);\n"
            "  const plainBuf = await crypto.subtle.decrypt(\n"
            "    { name: 'AES-GCM', iv: new Uint8Array(iv) },\n"
            "    cryptoKey,\n"
            "    new Uint8Array(data)\n"
            "  );\n"
            "  return new TextDecoder().decode(plainBuf);\n"
            "}"
        ),
    },
    "css-text-transformations": {
        "previewHtml": (
            "<style>"
            ".tt{display:flex;flex-direction:column;gap:8px;background:#F7F4EF;border:1px solid #EFEAE1;"
            "border-radius:8px;padding:14px;font-family:system-ui,sans-serif;font-size:13px;color:#22211F}"
            ".uppercase{text-transform:uppercase;color:#C45B3B;font-weight:600}"
            ".italic{font-style:italic}"
            ".underline{text-decoration:underline;text-decoration-color:#C45B3B}"
            "</style>"
            "<div class=\"tt\">"
            "<span class=\"uppercase\">texte en majuscules (uppercase)</span>"
            "<span class=\"italic\">Texte en italique (font-style: italic)</span>"
            "<span class=\"underline\">Texte souligné (text-decoration: underline)</span>"
            "</div>"
        ),
    },
    "css-text-decoration": {
        "previewHtml": (
            "<style>"
            ".td{display:flex;flex-direction:column;gap:8px;background:#F7F4EF;border:1px solid #EFEAE1;"
            "border-radius:8px;padding:14px;font-family:system-ui,sans-serif;font-size:13px;color:#22211F}"
            ".td p{margin:0}"
            ".dec-multi{text-decoration:underline line-through}"
            ".dec-color{text-decoration:underline;text-decoration-color:#C45B3B;text-decoration-thickness:2px}"
            ".dec-none{text-decoration:none;color:#C45B3B;font-weight:600}"
            "</style>"
            "<div class=\"td\">"
            "<p class=\"dec-multi\">Souligné + barré (underline line-through)</p>"
            "<p class=\"dec-color\">Soulignement coloré (#C45B3B)</p>"
            "<a href=\"#\" class=\"dec-none\">Lien sans soulignement (text-decoration: none)</a>"
            "</div>"
        ),
    },
}


def card_quality_score(card: dict) -> int:
    """Calcule un score pour conserver la meilleure version d'un ID en double."""
    score = 0
    score += len(card.get("intents", [])) * 20
    score += len(card.get("summary", ""))
    score += len(card.get("code", ""))
    score += 50 if card.get("previewHtml", "").strip() else 0
    if str(card.get("id", "")).startswith("card-"):
        score -= 200
    return score


def clean_html_entities(card: dict) -> bool:
    """Décode les entités HTML parasites dans title, summary et code."""
    changed = False
    for field in ("title", "summary", "code"):
        original = card.get(field, "")
        if isinstance(original, str) and "&" in original:
            decoded = html.unescape(original)
            if decoded != original:
                card[field] = decoded
                changed = True
    return changed


def find_semantic_duplicates(cards: list[dict], threshold: float = 0.45) -> list[tuple[dict, dict, float]]:
    """Repère les paires de fiches très proches dans un même langage (indice de Jaccard)."""
    token_cache = [normalize_tokens(f"{c.get('id', '')} {c.get('title', '')}") for c in cards]
    suspects = []
    for i in range(len(cards)):
        for j in range(i + 1, len(cards)):
            if cards[i].get("lang") != cards[j].get("lang"):
                continue
            t1, t2 = token_cache[i], token_cache[j]
            if not t1 or not t2:
                continue
            jaccard = len(t1 & t2) / len(t1 | t2)
            if jaccard >= threshold:
                suspects.append((cards[i], cards[j], jaccard))
    suspects.sort(key=lambda x: x[2], reverse=True)
    return suspects


def run_quality_audit(cards: list[dict]) -> int:
    """Audite la syntaxe, les règles natives et les aperçus de chaque fiche."""
    broken = []
    for card in cards:
        issues = validate_card_content(card, allow_invalid_json_ids=PEDAGOGICAL_NON_STRICT_JSON_IDS)
        if issues:
            broken.append((card.get("id", "?"), card.get("lang", "?"), issues))

    print(f"\n[AUDIT TECHNIQUE] Fiches avec anomalie : {len(broken)} / {len(cards)}")
    for cid, lang, issues in broken:
        print(f"  - [{lang}] {cid} : {', '.join(issues)}")
    return len(broken)


def main() -> None:
    parser = argparse.ArgumentParser(description="Nettoie et audite un fichier JSON de fiches dev-wiki.")
    parser.add_argument("--file", default=str(DEFAULT_FICHES_PATH), help="Chemin du fichier JSON cible")
    parser.add_argument("--apply", action="store_true", help="Applique les modifications sur disque")
    parser.add_argument("--audit", action="store_true", help="Lance l'audit technique complet (lecture seule)")
    parser.add_argument(
        "--fix-audit",
        action="store_true",
        help="Applique les suppressions de doublons et correctifs identifiés lors de l'audit",
    )
    parser.add_argument("--remove", nargs="*", default=[], help="Liste d'IDs exacts à supprimer manuellement")
    args = parser.parse_args()

    target_path = Path(args.file)
    if not target_path.is_absolute():
        target_path = (BASE_DIR / target_path).resolve()

    if not target_path.exists():
        print(f"[ERREUR] Fichier introuvable : {target_path}")
        return

    cards = json.loads(target_path.read_text(encoding="utf-8"))
    print(f"[INFO] Fichier : {target_path.name} ({len(cards)} fiches initiales)")

    if args.audit:
        run_quality_audit(cards)
        suspects = find_semantic_duplicates(cards)
        print(f"\n[AUDIT DOUBLONS] Paires sémantiques proches (>= 45 %) : {len(suspects)}")
        for c1, c2, score in suspects[:25]:
            print(f"  - ({score:.0%}) [{c1['lang']}] {c1['id']} <-> {c2['id']}")
        return

    # 1. Suppression manuelle + suppressions d'audit si --fix-audit
    to_remove = set(args.remove)
    if args.fix_audit:
        to_remove |= AUDIT_DUPLICATE_IDS_TO_REMOVE

    if to_remove:
        before = len(cards)
        cards = [c for c in cards if c.get("id") not in to_remove]
        print(f"[INFO] Fiches retirées (doublons / suppressions) : {before - len(cards)}")

    # 2. Correctifs ciblés sur fiches conservées si --fix-audit
    if args.fix_audit:
        patched = []
        for card in cards:
            patch = AUDIT_CARD_PATCHES.get(card.get("id", ""))
            if patch:
                card.update(patch)
                patched.append(card["id"])
        print(f"[INFO] Fiches corrigées automatiquement : {len(patched)} -> {patched}")

    # 3. Dédoublonnage des IDs exacts (garde la meilleure version)
    by_id: dict[str, dict] = {}
    exact_dupes = []
    for card in cards:
        cid = card.get("id", "")
        if cid not in by_id:
            by_id[cid] = card
        else:
            exact_dupes.append(cid)
            if card_quality_score(card) > card_quality_score(by_id[cid]):
                by_id[cid] = card

    cleaned_cards = list(by_id.values())
    print(f"[INFO] Doublons d'ID exacts retirés : {len(exact_dupes)}")

    # 4. Nettoyage des entités HTML dans title/summary/code
    unescaped_ids = [c["id"] for c in cleaned_cards if clean_html_entities(c)]
    print(f"[INFO] Entités HTML nettoyées : {len(unescaped_ids)}")

    # 5. Rapport d'audit après nettoyage
    run_quality_audit(cleaned_cards)
    suspects = find_semantic_duplicates(cleaned_cards)
    print(f"\n[AUDIT] Doublons sémantiques restants ({len(suspects)} paires) :")
    for c1, c2, score in suspects[:20]:
        print(f"  - ({score:.0%}) [{c1['lang']}] {c1['id']} <-> {c2['id']}")

    if not args.apply:
        print("\n[DRY-RUN] Aucune écriture effectuée. Relance avec --apply pour sauvegarder.")
        return

    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_path = BACKUPS_DIR / f"fiches-{stamp}-pre-clean.json"
    shutil.copy2(target_path, backup_path)
    atomic_write_json(target_path, cleaned_cards)
    print(f"\n[OK] Sauvegarde créée : {backup_path}")
    print(f"[OK] {len(cleaned_cards)} fiches enregistrées dans {target_path}.")


if __name__ == "__main__":
    main()