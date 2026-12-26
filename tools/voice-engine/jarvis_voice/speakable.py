"""Makes text easy to say for the voice: short forms, %, money and units become words
(English + German). Only the text sent to the voice changes; chat history and the screen
keep the original. NO_END tells the chunker which dots are not a sentence end
("z.B. das", "e.g. this", "am 3. Mai")."""

from __future__ import annotations

import re

# short forms whose dot is not a sentence end (lower case, without the last dot)
NO_END = re.compile(
    r"(?:(?<![\w.])(?:e\.g|i\.e|[ezdui]|etc|vs|approx|incl"
    r"|mr|mrs|ms|dr|prof|nr|z\.\s?b|d\.\s?h|u\.\s?a|usw|bzw|ca|evtl|ggf"
    r"|inkl|zzgl|vgl|bspw|sog|ehem|mio|mrd"
    r"|jan|feb|mär|apr|aug|sep|sept|okt|nov|dez)"
    r"|(?<![\w.,])\d{1,2})\.$",
    re.I,
)

_EN = [
    (r"\betc\.(?=\s+(?-i:[A-Z])|\s*$)", "et cetera."),
    (r"\be\.\s?g\.", "for example"),
    (r"\bi\.\s?e\.", "that is"),
    (r"\betc\.", "et cetera"),
    (r"\bvs\.?(?=\s)", "versus"),
    (r"\bapprox\.", "approximately"),
    (r"\bincl\.", "including"),
    (r"\bMrs\.", "Missus"),
    (r"\bMr\.", "Mister"),
    (r"\bDr\.", "Doctor"),
    (r"\bProf\.", "Professor"),
    (r"\bkm/h\b", "kilometres per hour"),
    (r"\s?&\s?", " and "),
]
_DE = [
    (r"\bz\.\s?B\.", "zum Beispiel"),
    (r"\bd\.\s?h\.", "das heißt"),
    (r"\bu\.\s?a\.", "unter anderem"),
    (r"\busw\.(?=\s+(?-i:[A-ZÄÖÜ])|\s*$)", "und so weiter."),
    (r"\busw\.", "und so weiter"),
    (r"\bbzw\.", "beziehungsweise"),
    (r"\bca\.", "circa"),
    (r"\bevtl\.", "eventuell"),
    (r"\bggf\.", "gegebenenfalls"),
    (r"\binkl\.", "inklusive"),
    (r"\bzzgl\.", "zuzüglich"),
    (r"\bvgl\.", "vergleiche"),
    (r"\bbspw\.", "beispielsweise"),
    (r"\bNr\.", "Nummer"),
    (r"\bDr\.", "Doktor"),
    (r"\bProf\.", "Professor"),
    (r"\bMio\.", "Millionen"),
    (r"\bMrd\.", "Milliarden"),
    (r"\bkm/h\b", "Kilometer pro Stunde"),
    (r"\s?&\s?", " und "),
    # the HUD already turns 12°C into English words: say them in German
    (r"\bdegrees? centigrade\b", "Grad Celsius"),
    (r"\bdegrees? Fahrenheit\b", "Grad Fahrenheit"),
]
_WORDS = {
    "en": {
        "%": "percent",
        "€": "euros",
        "$": "dollars",
        "£": "pounds",
        "C": "degrees Celsius",
        "F": "degrees Fahrenheit",
    },
    "de": {
        "%": "Prozent",
        "€": "Euro",
        "$": "Dollar",
        "£": "Pfund",
        "C": "Grad Celsius",
        "F": "Grad Fahrenheit",
    },
}
_NUM = r"(\d+(?:[.,]\d+)*)"
_CMP = {
    k: [(re.compile(a, re.I), b) for a, b in v] for k, v in (("en", _EN), ("de", _DE))
}


def expand(text: str, lang: str | None = "en") -> str:
    if not text:
        return text
    lg = "de" if str(lang or "").lower().startswith("de") else "en"
    words = _WORDS[lg]

    def degrees(m: re.Match[str]) -> str:
        unit = m.group(2) or ("F" if "℉" in m.group(0) else "C")
        return m.group(1) + " " + words[unit]

    for rx, spoken in _CMP[lg]:
        text = rx.sub(spoken, text)
    text = re.sub(_NUM + r"\s?(?:°\s?([CF])\b|℃|℉)", degrees, text)
    text = re.sub(_NUM + r"\s?%", lambda m: m.group(1) + " " + words["%"], text)
    # €5 -> 5 euros, 5 € -> 5 Euro
    text = re.sub(
        r"([€$£])\s?" + _NUM,
        lambda m: m.group(2) + " " + words[m.group(1)],
        text,
    )
    text = re.sub(
        _NUM + r"\s?([€$£])",
        lambda m: m.group(1) + " " + words[m.group(2)],
        text,
    )
    text = re.sub(_NUM + r"\s?EUR\b", lambda m: m.group(1) + " " + words["€"], text)
    return re.sub(r"\s{2,}", " ", text).strip()
