"""One printable layout for PDF and paged PNG. Text is always literal."""
from io import BytesIO
from pathlib import Path
from threading import Lock
from zipfile import ZipFile
from decimal import Decimal

FONTS = Path(__file__).parent / 'fonts'
MONEY = set('Amount|Balance|Rate|Sales|Purchase|Profit|Adjusted Profit|Payment Received|Payment Paid|Opening|Receivable|Payable|Net Outstanding|Unclassified Balance|Old Bal|Purchases|Payment|Total|Debit|Credit|Account Balance|Active Balance|Net|Bill Amount|Paid|Outstanding'.split('|'))
PDFIUM = Lock()


def indian(value):
    amount = Decimal(str(value))
    whole, fraction = f'{abs(amount):.2f}'.split('.')
    groups = [whole[-3:]]
    whole = whole[:-3]
    while whole:
        groups.insert(0, whole[-2:])
        whole = whole[:-2]
    return ('-' if amount < 0 else '') + ','.join(groups) + '.' + fraction


def pdf(title, columns, rows, meta, formatter):
    from fpdf import FPDF
    from fpdf.fonts import FontFace
    green = (22, 79, 64)

    class Statement(FPDF):
        def header(self):
            self.set_text_color(*green)
            self.set_font('Noto', size=11)
            self.multi_cell(0, 6, 'KNP Signature   /   '+title, new_x='LMARGIN')
            self.set_text_color(36, 52, 49)
            self.set_font('Noto', size=8)
            for line in meta:
                self.multi_cell(0, 4, str(line), new_x='LMARGIN')
            self.ln(3)

        def footer(self):
            self.set_y(-12)
            self.set_font('Noto',size=8)
            self.cell(0,5,f'KNP Signature     /     Page {self.page_no()}',align='R')

    doc = Statement(orientation='L',format='A3' if len(columns)>10 else 'A4')
    doc.add_font('Noto',fname=FONTS/'NotoSans.ttf')
    doc.add_font('Hindi',fname=FONTS/'NotoSansDevanagari.ttf')
    doc.set_font('Noto',size=9)
    doc.set_fallback_fonts(['Hindi'])
    doc.set_text_shaping(True)
    doc.set_auto_page_break(True,16)
    doc.set_title(title)
    doc.add_page()
    doc.set_draw_color(203,217,210)
    table = []
    for row in rows:
        values = []
        for col in columns:
            v = row.get(col)
            values.append(indian(v) if col in MONEY and isinstance(v,(int,float,Decimal)) else formatter(col,v))
        table.append(values)
    if not table:
        table.append(['No records']+['']*(len(columns)-1))
    widths = [max(19, min(66 if c in ('Party','Details') else 42,
                  5+max(doc.get_string_width(value) for value in [c]+[r[i] for r in table])))
              for i,c in enumerate(columns)]
    align = ['RIGHT' if c in MONEY or c.endswith(('Kg','NAG','KGS')) else 'LEFT' for c in columns]
    with doc.table(col_widths=widths, text_align=align, line_height=4.6,
                   padding=1.5, headings_style=FontFace(color=(255,255,255),fill_color=green),
                   cell_fill_color=(240,246,242),cell_fill_mode='ROWS') as grid:
        grid.row(columns)
        for values in table:
            grid.row(values,style=FontFace(fill_color=(245,230,192)) if 'Closing Balance' in values else None)
    return bytes(doc.output())


def images(content):
    import pypdfium2 as pdfium
    # PDFium requires serialization within a process.
    with PDFIUM, pdfium.PdfDocument(content) as doc:
        output = BytesIO()
        with ZipFile(output,'w') as archive:
            for index in range(len(doc)):
                page = doc[index]
                bitmap = page.render(scale=2)
                with archive.open(f'page-{index+1:04}.png','w') as stream:
                    bitmap.to_pil().save(stream,format='PNG')
                bitmap.close()
                page.close()
        return output.getvalue()
