from __future__ import annotations

import ast
import html
import json
import os
import re
import sys
import unicodedata
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
LM_STUDIO_URL = os.environ.get("LM_STUDIO_URL", "http://localhost:1235/v1/chat/completions")

LANG_PREFIXES = {
    "html": "html-",
    "css": "css-",
    "js": "js-",
    "python": "py-",
    "json": "json-",
}
ALLOWED_LANGS = set(LANG_PREFIXES.keys())
REQUIRED_KEYS = {"id", "lang", "title", "intents", "summary", "code", "previewHtml"}
DOUBLED_PREFIXES = ("html-html", "css-css-", "js-js-", "py-py-", "json-json-")

BANNED_LIBS = {
    "pandas", "numpy", "django", "flask", "requests", "aiohttp", "websockets",
    "pytz", "pythonjsonlogger", "joi", "express", "multer", "axios", "lodash",
    "jquery", "bootstrap", "tailwind", "react", "vue", "date-fns", "swagger",
}

STOP_WORDS = {
    "avec", "dans", "pour", "sans", "une", "des", "les", "sur", "par",
    "html", "html5", "css", "css3", "js", "javascript", "python", "json",
    "natif", "native", "natives", "natifs", "api", "en", "de", "du", "la",
    "le", "un", "et", "exemple", "exemples", "example", "utilisation", "utiliser",
}

ENGLISH_INTENT_WORDS = {
    "how", "to", "with", "without", "the", "from", "into", "using", "in", "for", "of", "and",
    "create", "make", "validate", "example", "examples", "tutorial", "implementing",
    "between", "convert", "handle", "handling", "check", "find", "cancel", "stop",
    "remove", "update", "files", "structure", "response", "execution", "links",
}

INLINE_HANDLER_RE = re.compile(r"\bon[a-z]+\s*=", re.IGNORECASE)
SUBMIT_BTN_RE = re.compile(r"""type\s*=\s*["']?submit["']?""", re.IGNORECASE)

SYSTEM_PROMPT = r"""Tu es un générateur strict de fiches techniques JSON pour un wiki développeur en français (HTML5, CSS3, JavaScript natif, Python 3 bibliothèque standard, JSON).

FORMAT DE SORTIE OBLIGATOIRE :
- Réponds UNIQUEMENT avec un seul objet JSON valide commençant par { et finissant par }.
- INTERDICTION absolue : texte avant/après, balises ```json, commentaires // ou /* */, virgules finales.
- Échappe correctement tous les guillemets internes (\") et retours à la ligne (\n) dans les chaînes JSON.

RÈGLES PAR CHAMP :
1. "id" : identifiant exact fourni dans la consigne (préfixe obligatoire : html-, css-, js-, py-, json-).
2. "lang" : valeur exacte parmi "html", "css", "js", "python", "json".
3. "title" : titre court, technique et précis en français (sans point final).
4. "intents" : tableau de EXACTEMENT 5 requêtes courtes de recherche en français, tout en minuscules, sans point d'interrogation "?". Chaque intent doit correspondre strictement à ce que montre le champ "code".
5. "summary" : 1 à 2 phrases directes expliquant le rôle technique, l'intérêt et les éventuels pièges/bonnes pratiques (sécurité, accessibilité). INTERDICTION de commencer par "Comment...", "Cette fiche..." ou "Voici...".
6. "code" : extrait ciblé, moderne, 100 % natif (zéro bibliothèque/framework externe), syntaxiquement exécutable, variables et noms techniques en anglais, commentaires obligatoires en français.
7. "previewHtml" :
   - Si lang est "js", "python" ou "json" : chaîne vide "" OBLIGATOIRE.
   - Si lang est "html" ou "css" : aperçu HTML/CSS 100 % autonome (rendu dans un iframe sandbox=""), sans <script>, sans attribut onclick/on*, sans bouton type="submit", sans URL externe (utiliser CSS pur ou SVG inline si besoin). Utilise la palette : #F7F4EF (fond), #EFEAE1 (surface), #22211F (texte), #C45B3B (accent). Si aucun rendu visuel pertinent n'est possible sans média externe, mets "".

EXEMPLE DE RÉFÉRENCE ATTENDU :
{
  "id": "css-accent-color-forms",
  "lang": "css",
  "title": "Styliser les contrôles natifs avec accent-color",
  "intents": [
    "changer couleur checkbox css",
    "propriete accent-color css",
    "colorer bouton radio et range css",
    "harmoniser formulaire natif css",
    "style checkbox sans tout recoder"
  ],
  "summary": "La propriété accent-color teinte automatiquement les cases à cocher, boutons radio, curseurs et barres progress tout en préservant l'accessibilité et le contraste natifs.",
  "code": "/* Appliquer la couleur d'accent aux contrôles natifs */\nform {\n  accent-color: #C45B3B;\n}\n\n:root {\n  color-scheme: light dark;\n}",
  "previewHtml": "<style>.ac{display:flex;flex-direction:column;gap:10px;background:#F7F4EF;border:1px solid #EFEAE1;border-radius:8px;padding:14px;font-family:system-ui,sans-serif;font-size:13px;color:#22211F;accent-color:#C45B3B}.ac-row{display:flex;align-items:center;gap:12px}</style><div class=\"ac\"><div class=\"ac-row\"><label><input type=\"checkbox\" checked> Case cochée</label><label><input type=\"radio\" name=\"d\" checked> Radio active</label></div><input type=\"range\" min=\"0\" max=\"100\" value=\"70\"></div>"
}"""

_MODEL_ID: str | None = None


def atomic_write_json(path: Path, data) -> None:
    """Écriture JSON atomique pour éviter toute corruption en cas d'arrêt brutal."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp_path, path)


def normalize_tokens(text: str) -> set[str]:
    """Normalise une chaîne en ensemble de mots-clés sans accents."""
    ascii_text = unicodedata.normalize("NFKD", text.lower()).encode("ascii", "ignore").decode("ascii")
    words = re.findall(r"[a-z0-9]+", ascii_text)
    return {w for w in words if len(w) > 2 and w not in STOP_WORDS}


def is_semantic_duplicate(
    cand_id: str,
    cand_title: str,
    lang: str,
    existing_cards: list[dict],
    threshold: float = 0.42,
) -> bool:
    """Vérifie si un sujet chevauche trop une fiche existante du même langage."""
    cand_tokens = normalize_tokens(f"{cand_id} {cand_title}")
    if not cand_tokens:
        return False
    for card in existing_cards:
        if card.get("lang") != lang:
            continue
        card_tokens = normalize_tokens(f"{card.get('id', '')} {card.get('title', '')}")
        if not card_tokens:
            continue
        jaccard = len(cand_tokens & card_tokens) / len(cand_tokens | card_tokens)
        if jaccard >= threshold:
            return True
    return False


def validate_card_content(card: dict, allow_invalid_json_ids: set[str] | None = None) -> list[str]:
    """Retourne la liste des anomalies techniques détectées sur une fiche."""
    issues: list[str] = []
    cid = str(card.get("id", "")).strip()
    lang = str(card.get("lang", "")).strip().lower()
    code = str(card.get("code", ""))
    preview = str(card.get("previewHtml", "")).strip()
    full_text = f"{cid} {card.get('title', '')} {code}".lower()

    if not cid or lang not in ALLOWED_LANGS:
        issues.append("id_ou_lang_invalide")
    if cid.startswith(DOUBLED_PREFIXES):
        issues.append("prefixe_double")

    tokens = set(re.findall(r"[a-z0-9_-]+", full_text))
    found_banned = sorted(tokens & BANNED_LIBS)
    if found_banned:
        issues.append(f"lib_externe({','.join(found_banned)})")

    if lang == "python":
        try:
            ast.parse(code)
        except SyntaxError as err:
            issues.append(f"syntaxe_python_invalide(L{err.lineno})")

    if lang == "json" and cid not in (allow_invalid_json_ids or set()):
        try:
            json.loads(code)
        except json.JSONDecodeError:
            issues.append("json_invalide")

    if lang in {"js", "python", "json"} and preview:
        issues.append("preview_interdit_pour_ce_langage")

    if lang in {"html", "css"} and preview:
        if re.search(r"https?://", preview, re.IGNORECASE) or "[BASE64" in preview:
            issues.append("preview_url_externe_ou_base64_casse")
        if re.search(r"<script\b", preview, re.IGNORECASE):
            issues.append("preview_contient_script")
        if INLINE_HANDLER_RE.search(preview):
            issues.append("preview_contient_attribut_on_event")
        if SUBMIT_BTN_RE.search(preview):
            issues.append("preview_contient_submit_bloque")

    return issues


def get_model_id() -> str:
    """Récupère automatiquement l'ID exact du modèle Qwen disponible dans LM Studio."""
    models_url = LM_STUDIO_URL.replace("/chat/completions", "/models")
    try:
        with urlopen(models_url, timeout=10) as resp:
            models = json.loads(resp.read().decode("utf-8")).get("data", [])
    except (HTTPError, URLError, OSError) as err:
        print(f"[ERREUR] Impossible de joindre LM Studio sur {models_url} : {err}")
        sys.exit(1)

    for model in models:
        if "qwen" in model["id"].lower():
            return model["id"]
    if not models:
        raise RuntimeError("Aucun modèle trouvé dans LM Studio.")
    return models[0]["id"]


def call_qwen(messages: list[dict], temperature: float = 0.4, max_tokens: int = 2048) -> str:
    global _MODEL_ID
    if _MODEL_ID is None:
        _MODEL_ID = get_model_id()
        print(f"[INFO] Modèle sélectionné : {_MODEL_ID} ({LM_STUDIO_URL})")

    payload = {
        "model": _MODEL_ID,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    req = Request(
        LM_STUDIO_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data["choices"][0]["message"]["content"].strip()
    except HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        print(f"\n[ERREUR HTTP {err.code}] Réponse LM Studio : {body}")
        sys.exit(1)
    except URLError as err:
        print(f"\n[ERREUR] Impossible de joindre LM Studio sur {LM_STUDIO_URL} : {err}")
        sys.exit(1)


def extract_json(raw_text: str):
    """Extrait le premier bloc JSON (objet ou tableau) et le parse."""
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text.strip(), flags=re.IGNORECASE)
    match = re.search(r"(\[.*\]|\{.*\})", cleaned, flags=re.DOTALL)
    if not match:
        raise ValueError("Aucun bloc JSON trouvé dans la réponse.")
    return json.loads(match.group(1))


def propose_topics(existing_cards: list[dict], count: int) -> list[dict]:
    """Passe 1 : demande au LLM une liste de nouveaux sujets sans doublon."""
    existing_ids = {c["id"] for c in existing_cards}
    by_lang: dict[str, list[str]] = {lang: [] for lang in sorted(ALLOWED_LANGS)}
    for card in existing_cards:
        lang = card.get("lang", "")
        if lang in by_lang:
            by_lang[lang].append(card["id"])

    existing_summary = "\n".join(
        f"- {lang.upper()} ({len(ids)}) : {', '.join(sorted(ids))}"
        for lang, ids in by_lang.items()
    )

    request_count = count + max(4, count // 2)
    prompt = (
        f"Propose exactement {request_count} nouveaux sujets de fiches techniques utiles et variés, "
        f"répartis équitablement entre html, css, js, python et json.\n"
        f"PRÉFIXES D'ID OBLIGATOIRES : html-, css-, js-, py- (pour python), json-.\n"
        f"INTERDICTION absolue de reprendre un sujet ou un concept proche de ces IDs déjà couverts :\n"
        f"{existing_summary}\n\n"
        f"Réponds UNIQUEMENT avec un tableau JSON :\n"
        f'[{{"id": "py-mon-sujet", "lang": "python", "title": "Titre en français"}}]'
    )
    raw = call_qwen(
        [
            {"role": "system", "content": "Tu réponds uniquement en JSON valide, sans texte autour."},
            {"role": "user", "content": prompt},
        ],
        temperature=0.65,
        max_tokens=3000,
    )
    topics = extract_json(raw)
    if not isinstance(topics, list):
        print(f"[DEBUG] Réponse inattendue (pas une liste) : {raw[:300]}")
        return []

    lang_aliases = {"javascript": "js", "py": "python", "html5": "html", "css3": "css"}
    valid_topics = []
    seen_ids = set(existing_ids)
    reference_cards = list(existing_cards)

    for item in topics:
        if not isinstance(item, dict):
            continue
        lang = lang_aliases.get(item.get("lang", "").strip().lower(), item.get("lang", "").strip().lower())
        title = item.get("title", "").strip()
        tid = item.get("id", "").strip().lower()

        if lang not in ALLOWED_LANGS or not title or not tid:
            continue

        prefix = LANG_PREFIXES[lang]
        if lang == "python" and tid.startswith("python-"):
            tid = "py-" + tid[len("python-"):]
        elif not tid.startswith(prefix):
            tid = prefix + tid

        if tid.startswith(DOUBLED_PREFIXES) or tid in seen_ids:
            continue
        if is_semantic_duplicate(tid, title, lang, reference_cards):
            print(f"[FILTRE] Doublon sémantique ignoré : {tid} ({title})")
            continue

        topic = {"id": tid, "lang": lang, "title": title}
        valid_topics.append(topic)
        seen_ids.add(tid)
        reference_cards.append(topic)
        if len(valid_topics) >= count:
            break

    if not valid_topics:
        print(f"[DEBUG] Aucun sujet retenu. Réponse brute :\n{raw[:500]}")
    return valid_topics


def generate_card(topic: dict) -> dict | None:
    """Passe 2 : génère une fiche complète et valide strictement son contenu."""
    preview_rule = (
        "Remplis previewHtml avec un aperçu visuel autonome (zéro <script>, zéro onclick, zéro submit, palette #F7F4EF, #EFEAE1, #22211F, #C45B3B)."
        if topic["lang"] in {"html", "css"}
        else 'previewHtml DOIT être une chaîne vide "".'
    )
    prompt = (
        f"Génère UNE SEULE fiche JSON (un objet {{...}}, pas un tableau) pour :\n"
        f'- id : "{topic["id"]}"\n'
        f'- lang : "{topic["lang"]}"\n'
        f'- title : "{topic["title"]}"\n'
        f"{preview_rule}"
    )
    raw = call_qwen(
        [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
        temperature=0.35,
        max_tokens=2048,
    )
    card = extract_json(raw)
    if isinstance(card, list) and len(card) == 1:
        card = card[0]
    if not isinstance(card, dict) or not REQUIRED_KEYS.issubset(card.keys()):
        return None

    card["id"] = topic["id"]
    card["lang"] = topic["lang"]

    for field in ("title", "summary", "code"):
        if isinstance(card.get(field), str):
            card[field] = html.unescape(card[field])

    if not isinstance(card["intents"], list):
        return None
    clean_intents = []
    for raw_intent in card["intents"]:
        intent = str(raw_intent).strip().lower().rstrip("?")
        words = set(re.findall(r"[a-z]+", intent))
        if intent and not (words & ENGLISH_INTENT_WORDS):
            clean_intents.append(intent)
    if len(clean_intents) < 3:
        print("(intents anglais) ", end="")
        return None
    card["intents"] = clean_intents[:5]

    if not str(card["code"]).strip() or not str(card["summary"]).strip():
        return None

    if card["lang"] in {"js", "python", "json"}:
        card["previewHtml"] = ""

    # Validation technique stricte avant acceptation
    issues = validate_card_content(card)
    if issues:
        print(f"(rejetée: {', '.join(issues)}) ", end="")
        return None

    return card