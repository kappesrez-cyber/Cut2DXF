"""Генерирует эталонный шаблон DXF R2000 (AC1015) для HTML-версии через ezdxf.
Запуск: python web/make_template.py  (результат: web/src/r2000_template.dxf)"""
import io
import re
from pathlib import Path

import ezdxf
from ezdxf import units

doc = ezdxf.new("R2000", setup=False)
doc.units = units.MM
doc.header["$MEASUREMENT"] = 1
doc.layers.add("CUT", color=1)
msp = doc.modelspace()
msp.add_lwpolyline([(0, 0), (1, 0), (1, 1)], close=True, dxfattribs={"layer": "CUT"})
buf = io.StringIO()
doc.write(buf)
s = buf.getvalue()

# сущность-заглушка -> маркер
m = re.search(r"  0\nLWPOLYLINE\n.*?(?=  0\nENDSEC)", s, re.S)
ent = m.group(0)
owner = re.search(r"330\n(\w+)\n", ent).group(1)
s = s[: m.start()] + "@@ENTITIES@@\n" + s[m.end():]
seed = re.search(r"\$HANDSEED\n  5\n(\w+)\n", s).group(1)
s = re.sub(r"(\$HANDSEED\n  5\n)\w+\n", r"\1@@HANDSEED@@\n", s)
for var in ("EXTMIN", "EXTMAX"):
    s = re.sub(r"(\$%s\n 10\n)[^\n]+\n 20\n[^\n]+\n" % var, r"\1@@%s_X@@\n 20\n@@%s_Y@@\n" % (var, var), s)
assert s.count("@@") == 12, s.count("@@")
s = s.replace("@@ENTITIES@@", "@@ENTITIES@@", 1)
out = Path(__file__).parent / "src" / "r2000_template.dxf"
out.write_text("@@OWNER=" + owner + ";SEED=" + seed + "@@\n" + s, encoding="ascii")
print(out, len(s), "owner", owner)
