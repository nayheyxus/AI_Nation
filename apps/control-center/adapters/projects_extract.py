"""PROJECTS Phase 2 — document extraction: PDF and HTML.

Deterministic, local, honest:

- **PDF** goes through pypdf (a real text-extraction path). The extractor
  identity and version are recorded on the asset; extracted text carries
  per-page provenance (each page's line range in the extracted text). A PDF
  with no extractable text reports `NO_TEXT_LAYER` — OCR is a separate,
  explicit, not-yet-built capability and is NEVER invoked silently. If pypdf
  is not installed on this machine, extraction reports
  `EXTRACTOR_UNAVAILABLE` with the reason — support is never faked.
- **HTML** is parsed with the standard library's html.parser: script/style/
  noscript/template contents are dropped, block boundaries become newlines,
  whitespace is collapsed deterministically, and the <title> is captured as
  provenance. Nothing is executed and nothing is fetched — this module must
  never import any network facility; a structural test enforces that.

Both extractors produce the same shape:
    {"ok": True, "text": str, "extractor": "name@version",
     "pages": [{"page": n, "start_line": a, "end_line": b, "chars": c}] | None,
     "title": str | None}
or  {"ok": False, "code": "...", "reason": "..."}
"""

from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import Any

PDF_MAGIC = b"%PDF-"


# ---------------------------------------------------------------------------
# PDF — pypdf when present, honest refusal when not
# ---------------------------------------------------------------------------

def pdf_extractor_identity() -> str | None:
    try:
        import pypdf
        return f"pypdf@{getattr(pypdf, '__version__', 'unknown')}"
    except ImportError:
        return None


def extract_pdf(data: bytes) -> dict[str, Any]:
    identity = pdf_extractor_identity()
    if identity is None:
        return {"ok": False, "code": "EXTRACTOR_UNAVAILABLE",
                "reason": "pypdf is not installed on this machine — PDF "
                          "text extraction is unavailable, and unavailable "
                          "is what it says (pip install pypdf)"}
    import io

    from pypdf import PdfReader
    try:
        reader = PdfReader(io.BytesIO(data))
        page_texts = []
        for page in reader.pages:
            text = page.extract_text() or ""
            page_texts.append(text.strip("\n"))
    except Exception as exc:
        return {"ok": False, "code": "PDF_UNREADABLE",
                "reason": f"{type(exc).__name__}: {exc}"}

    if not any(t.strip() for t in page_texts):
        return {"ok": False, "code": "NO_TEXT_LAYER",
                "reason": "the PDF contains no extractable text layer — "
                          "OCR is a separate explicit capability and is "
                          "never invoked silently"}

    # deterministic assembly with per-page line provenance
    lines_so_far = 0
    pages = []
    parts = []
    for index, text in enumerate(page_texts, start=1):
        body = text if text.strip() else ""
        part_lines = body.count("\n") + 1 if body else 0
        pages.append({"page": index,
                      "start_line": lines_so_far + 1 if part_lines else None,
                      "end_line": lines_so_far + part_lines if part_lines else None,
                      "chars": len(body)})
        if body:
            parts.append(body)
            lines_so_far += part_lines
    return {"ok": True, "text": "\n".join(parts), "extractor": identity,
            "pages": pages, "title": None}


# ---------------------------------------------------------------------------
# HTML — stdlib parser, scripts/styles dropped, nothing fetched
# ---------------------------------------------------------------------------

_DROP_CONTENT = {"script", "style", "noscript", "template", "head"}
_BLOCK_TAGS = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5",
               "h6", "section", "article", "header", "footer", "pre",
               "blockquote", "table", "ul", "ol"}


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.title_parts: list[str] = []
        self._drop_depth = 0
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in _DROP_CONTENT:
            self._drop_depth += 1
        if tag == "title":
            self._in_title = True
        if tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in _DROP_CONTENT and self._drop_depth:
            self._drop_depth -= 1
        if tag == "title":
            self._in_title = False
        if tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data):
        if self._in_title:
            self.title_parts.append(data)
            return
        if self._drop_depth == 0 and data:
            self.parts.append(data)


def extract_html(data: bytes) -> dict[str, Any]:
    try:
        raw = data.decode("utf-8", errors="replace")
    except Exception as exc:  # pragma: no cover — decode with replace is total
        return {"ok": False, "code": "HTML_UNREADABLE", "reason": str(exc)}
    parser = _TextExtractor()
    try:
        parser.feed(raw)
        parser.close()
    except Exception as exc:
        return {"ok": False, "code": "HTML_UNREADABLE",
                "reason": f"{type(exc).__name__}: {exc}"}
    text = "".join(parser.parts)
    # deterministic whitespace: collapse runs of spaces, then blank-line runs
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = "\n".join(line.strip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if not text:
        return {"ok": False, "code": "NO_READABLE_TEXT",
                "reason": "the document contains no readable text outside "
                          "scripts, styles and markup"}
    title = " ".join("".join(parser.title_parts).split()) or None
    return {"ok": True, "text": text, "extractor": "stdlib-html-parser@1",
            "pages": None, "title": title}


def looks_like_html(name: str, data: bytes) -> bool:
    lowered = name.lower()
    if lowered.endswith((".html", ".htm")):
        return True
    head = data[:512].lstrip().lower()
    return head.startswith(b"<!doctype html") or head.startswith(b"<html")
