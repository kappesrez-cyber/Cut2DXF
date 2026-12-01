"""Собирает один самодостаточный файл Cut2DXF.html из web/src и web/vendor.
Запуск: python web/build.py"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parent / "Cut2DXF.html"


def inline(text: str) -> str:
    low = text.lower()
    assert "</script" not in low and "<!--" not in text, "unsafe inline script"
    return text


def main() -> None:
    html = (ROOT / "src" / "app.html").read_text(encoding="utf-8")
    parts = {
        "/*__PDFJS__*/": (ROOT / "vendor" / "pdf.min.js").read_text(encoding="utf-8"),
        "/*__PDFJS_WORKER__*/": (ROOT / "vendor" / "pdf.worker.min.js").read_text(encoding="utf-8"),
        "/*__CORE__*/": (ROOT / "src" / "core.js").read_text(encoding="utf-8"),
    }
    tpl = (ROOT / "src" / "r2000_template.dxf").read_text(encoding="ascii")
    parts["/*__R2000__*/"] = json.dumps(tpl)
    for marker, code in parts.items():
        assert html.count(marker) == 1, marker
        html = html.replace(marker, inline(code))
    OUT.write_text(html, encoding="utf-8")
    print(f"{OUT} ({OUT.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
