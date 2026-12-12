"""Make a local, synthetic two-page form. No project or network access."""
import sys
import fitz

with fitz.open() as doc:
    page = doc.new_page(width=595, height=842)
    page.insert_text((50, 74), "INVOICE   /   2026", fontsize=23)
    page.draw_line((50, 92), (540, 92))
    page.insert_text((55, 189), "Amount:", fontsize=22)
    with fitz.open() as numbers:
        source = numbers.new_page(width=240, height=60)
        source.insert_text((10, 40), "12345", fontsize=28)
        page.insert_image(fitz.Rect(220, 150, 460, 210), pixmap=source.get_pixmap(matrix=fitz.Matrix(2,2)))
    page.insert_text((55, 282), "Reference: 9876", fontsize=18)
    for y, name, amount in [(410,"APPLE","100"),(490,"BANANA",""),(570,"CHERRY","300")]:
        page.insert_text((60,y),name,fontsize=22)
        page.insert_text((380,y),amount,fontsize=22)
    doc.new_page().insert_text((50,100), "Page 2")
    doc.save(sys.argv[1])
