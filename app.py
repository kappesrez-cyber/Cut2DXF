"""Cut2DXF — веб-интерфейс. Запуск: streamlit run app.py"""
from pathlib import Path

import streamlit as st

from cut2dxf import Options, convert_bytes
from cut2dxf.converter import RASTER_EXT
from cut2dxf.preview import to_svg

st.set_page_config(page_title="Cut2DXF", page_icon="✂️", layout="wide")
st.title("✂️ Cut2DXF")
st.caption("PNG · JPG · PDF · SVG · DXF → DXF для лазерной резки и CAD (мм, замкнутые полилинии)")

up = st.file_uploader("Перетащите файл", type=["png", "jpg", "jpeg", "bmp", "tif", "tiff",
                                               "webp", "pdf", "svg", "dxf"])

with st.sidebar:
    st.header("Размер")
    size_mode = st.radio("Масштаб", ["Как в файле", "Задать ширину", "Задать высоту"],
                         horizontal=False)
    width = height = None
    if size_mode == "Задать ширину":
        width = st.number_input("Ширина, мм", min_value=0.1, value=100.0, step=1.0)
    elif size_mode == "Задать высоту":
        height = st.number_input("Высота, мм", min_value=0.1, value=100.0, step=1.0)

    ext = Path(up.name).suffix.lower() if up else ""
    is_raster = ext in RASTER_EXT
    is_pdf = ext == ".pdf"

    pdf_mode, pdf_page = "auto", 1
    if is_pdf:
        st.header("PDF")
        pdf_page = st.number_input("Страница", min_value=1, value=1, step=1)
        pdf_mode = st.selectbox("Режим", ["auto", "vector", "raster"],
                                format_func={"auto": "Авто (векторы, иначе картинка)",
                                             "vector": "Только векторы",
                                             "raster": "Трассировать как картинку"}.get)

    dpi = threshold = None
    invert, smooth, min_area, blur = False, 1.5, 0.5, 1
    if is_raster or (is_pdf and pdf_mode != "vector"):
        st.header("Трассировка картинки")
        if size_mode == "Как в файле":
            dpi_in = st.number_input("DPI (0 = из файла)", min_value=0, value=0 if is_raster else 300,
                                     step=50)
            dpi = float(dpi_in) or None
        elif is_pdf:
            dpi = 300.0
        auto_thr = st.checkbox("Автопорог", value=True)
        if not auto_thr:
            threshold = st.slider("Порог яркости", 1, 254, 128)
        invert = st.checkbox("Инвертировать (деталь светлая на тёмном фоне)")
        smooth = st.slider("Сглаживание", 0.0, 5.0, 1.5, 0.5)
        blur = st.slider("Размытие перед порогом", 0, 5, 1)
        min_area = st.number_input("Мин. площадь пятна, мм²", min_value=0.0, value=0.5, step=0.5)

    st.header("Очистка и вывод")
    tol = st.number_input("Точность, мм", min_value=0.005, value=0.05, step=0.01, format="%.3f")
    join = st.number_input("Склейка концов, мм", min_value=0.0, value=0.05, step=0.05,
                           format="%.3f")
    min_len = st.number_input("Удалять элементы короче, мм", min_value=0.0, value=0.0, step=0.5)
    version = st.selectbox("Версия DXF", ["R2000", "R12", "R2007", "R2010", "R2013", "R2018"],
                           help="R2000 открывается почти везде. R12 — для старых станков "
                                "и программ (LaserCut, старые RDWorks).")

if not up:
    st.info("Загрузите файл. Растровые картинки (PNG/JPG) будут векторизованы: "
            "тёмное — деталь, светлое/прозрачное — фон.")
    st.stop()

opt = Options(width_mm=width, height_mm=height, dpi=dpi, threshold=threshold, invert=invert,
              blur=blur, smooth=smooth, min_area_mm2=min_area, pdf_page=int(pdf_page) - 1,
              pdf_mode=pdf_mode, join_tol_mm=join, tolerance_mm=tol, min_length_mm=min_len,
              dxf_version=version)

try:
    with st.spinner("Конвертация…"):
        res = convert_bytes(up.getvalue(), ext, opt)
except Exception as e:  # noqa: BLE001
    st.error(f"Не удалось обработать файл: {e}")
    st.stop()

s = res.stats
c1, c2, c3, c4 = st.columns(4)
c1.metric("Размер, мм", f"{s['width_mm']:.1f} × {s['height_mm']:.1f}")
c2.metric("Контуров", s["contours"], f"незамкнутых {s['open']}" if s["open"] else None,
          delta_color="inverse")
c3.metric("Длина реза, м", f"{s['cut_length_mm'] / 1000:.2f}")
c4.metric("Вершин", s["vertices"])

for w in res.drawing.warnings:
    st.warning(w)

left, right = st.columns([3, 1])
with left:
    st.markdown(to_svg(res.drawing), unsafe_allow_html=True)
with right:
    if is_raster:
        st.image(up.getvalue(), caption="Исходник", use_container_width=True)
    st.download_button("⬇️ Скачать DXF", res.dxf, file_name=Path(up.name).stem + ".dxf",
                       mime="application/dxf", type="primary", use_container_width=True)
    st.caption("Единицы: миллиметры. Слой CUT. Все контуры — полилинии.")
