# -*- coding: utf-8 -*-
"""生成小程序 tabBar 图标（81x81，普通灰 / 选中绿）"""
import fitz
import os

OUT = os.path.join(ROOT := os.path.dirname(os.path.abspath(__file__)), 'miniprogram', 'icons')
os.makedirs(OUT, exist_ok=True)
ICONS = {'review': '背', 'book': '册', 'sync': '步'}
GRAY = (0x8a / 255, 0x85 / 255, 0x78 / 255)
GREEN = (0x2f / 255, 0x6a / 255, 0x4f / 255)

for name, ch in ICONS.items():
    for tag, color in (('', GRAY), ('_on', GREEN)):
        doc = fitz.open()
        page = doc.new_page(width=81, height=81)
        page.draw_rect(fitz.Rect(4, 4, 77, 77), radius=0.25,
                       color=color, fill=None, width=2.4)
        page.insert_text(fitz.Point(22, 56), ch, fontsize=34,
                         fontfile='C:/Windows/Fonts/msyh.ttc', fontname='msyh',
                         color=color)
        pix = page.get_pixmap(matrix=fitz.Matrix(2, 2))
        pix.save(os.path.join(OUT, name + tag + '.png'))
        doc.close()
print('icons done:', os.listdir(OUT))
