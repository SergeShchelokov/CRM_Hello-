"""The main batch PDF layout, with a source-batch subheading on every page."""
from collections import Counter
from xml.sax.saxutils import escape, quoteattr

from pypdf import PdfReader
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Table, TableStyle

PAGE = landscape(A4)
WIDTHS = [95, 105, 80, 75, 72, 125, 75, 73, 70, 36]
NAVY = colors.HexColor("#20394D")
INK = colors.HexColor("#213643")
MUTED = colors.HexColor("#526775")


for alias, file in (("ArialBook", "arial.ttf"), ("ArialBold", "arialbd.ttf")):
    pdfmetrics.registerFont(TTFont(alias, f"C:/Windows/Fonts/{file}"))
heading = ParagraphStyle(
    "Heading", fontName="ArialBold", fontSize=9, leading=11,
    textColor=colors.white, alignment=TA_CENTER,
)
body = ParagraphStyle("Body", fontName="ArialBook", fontSize=9.1, leading=12.2, textColor=INK)
discovery = ParagraphStyle("Discovery", parent=body, fontSize=8.7)
numbered = ParagraphStyle("Row number", parent=body, alignment=TA_RIGHT, textColor=MUTED)

def make_table(headers, contacts):
    cells = [[Paragraph(escape(label), heading) for label in headers]]
    for contact in contacts:
        line = []
        for index, (label, url) in enumerate(contact):
            text = escape(label)
            if url:
                if index < 2 or index == 8:
                    text = f"<u>{text}</u>"
                text = f'<link href={quoteattr(url)} color="#155B88">{text}</link>'
            style = {7: discovery, 9: numbered}.get(index, body)
            if index < 2:
                text_width = pdfmetrics.stringWidth(label, body.fontName, body.fontSize)
                usable_width = WIDTHS[index] - 13
                if text_width > usable_width:
                    style = ParagraphStyle(
                        "Long profile handle", parent=body,
                        fontSize=body.fontSize * usable_width / text_width,
                    )
            line.append(Paragraph(text, style))
        cells.append(line)

    table = Table(cells, colWidths=WIDTHS, repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F1F6FA")]),
        ("LINEBELOW", (0, 1), (-1, -1), 0.32, colors.HexColor("#D5E0E8")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    return table


HEADERS = ("Instagram", "Telegram", "Город", "Публикации / Reels", "Просмотры Reels",
           "Тип и подтверждение Telegram", "Источник города", "Тематика", "КАНАЛ", "№")


def render(path, name, sections, subject):
    pages = []
    available = PAGE[1] - 80 - 40 - 12
    for batch, rows in sections.items():
        group = []
        for row in rows:
            if group and make_table(HEADERS, group + [row]).wrap(sum(WIDTHS), available)[1] > available:
                pages.append((batch, group))
                group = []
            group.append(row)
        if group:
            pages.append((batch, group))

    total = sum(len(rows) for rows in sections.values())
    def header(canvas, doc):
        batch, _ = pages[doc.page-1]
        width, height = PAGE
        canvas.setSubject(subject)
        canvas.setFillColor(NAVY)
        canvas.setFont("ArialBold", 22)
        canvas.drawString(24, height-42, name)
        canvas.setFont("ArialBold", 13)
        canvas.drawString(24, height-65, f"Исходная пачка №{batch}")
        canvas.setFillColor(MUTED)
        canvas.setFont("ArialBook", 10)
        canvas.drawRightString(width-24, height-42, f"Всего в отчёте: {total}")
        canvas.drawRightString(width-24, height-65, f"Из этой пачки: {len(sections[batch])}")
        canvas.setStrokeColor(colors.HexColor("#CDD9E2"))
        canvas.line(24, 38, width-24, 38)
        canvas.setFont("ArialBook", 9)
        canvas.drawString(24, 23, "Номера идут по общему списку. Ссылки сохранены из исходной таблицы.")
        canvas.drawRightString(width-24, 23, f"{doc.page} / {len(pages)}")
    doc = SimpleDocTemplate(str(path), pagesize=PAGE, leftMargin=18, rightMargin=18,
                            topMargin=80, bottomMargin=40, title=name, subject=subject)
    story = []
    for _, rows in pages:
        if story:
            story.append(PageBreak())
        story.append(make_table(HEADERS,rows))
    doc.build(story,onFirstPage=header,onLaterPages=header)
    document = PdfReader(path)
    if len(document.pages) != len(pages):
        raise ValueError("Нарушена разбивка таблицы по страницам")
    for page, (batch, rows) in zip(document.pages, pages):
        text = " ".join(page.extract_text().split())
        links = Counter(a.get_object()["/A"]["/URI"] for a in page.get("/Annots", [])
                        if a.get_object().get("/Subtype") == "/Link")
        expected = Counter(url for row in rows for _, url in row if url)
        if expected - links or f"Исходная пачка №{batch}" not in text or any(
            row[0][0] not in text or row[-1][0] not in text.split() for row in rows):
            raise ValueError(f"Не удалось подтвердить строки и ссылки в разделе №{batch}")
