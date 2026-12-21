#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Переводит «значок.svg» в PNG трёх размеров. Нужен PyMuPDF:
    /usr/bin/python3 сделать.py
Запускается только при смене рисунка значка; готовые PNG лежат рядом."""
from pathlib import Path
import fitz

здесь = Path(__file__).resolve().parent
рисунок = fitz.open(stream=(здесь / "значок.svg").read_bytes(), filetype="svg")
страница = рисунок[0]
for размер in (180, 192, 512):
    масштаб = размер / страница.rect.width
    картинка = страница.get_pixmap(matrix=fitz.Matrix(масштаб, масштаб), alpha=False)
    картинка.save(str(здесь / f"icon-{размер}.png"))
    print(f"icon-{размер}.png: {картинка.width}×{картинка.height}")
