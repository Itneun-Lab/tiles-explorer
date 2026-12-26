"""Generate four-page documents with visible page numbers, without Office."""
import base64
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

out = Path(__file__).parent / '.fixtures'
out.mkdir(exist_ok=True)
(out / 'viewer-photo.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#356b83"/><circle cx="800" cy="500" r="250" fill="#e8bc73"/><text x="800" y="520" text-anchor="middle" font-size="64">Viewer QA</text></svg>', encoding='utf-8')

# Minimal PDF with independent pages and readable page labels.
objects = [b'<< /Type /Catalog /Pages 2 0 R >>',
           b'<< /Type /Pages /Count 4 /Kids [3 0 R 5 0 R 7 0 R 9 0 R] >>']
for i in range(4):
    objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 11 0 R >> >> /Contents {4+i*2} 0 R >>'.encode())
    stream = f'BT /F1 48 Tf 100 600 Td (PAGE {i+1}) Tj ET'.encode()
    objects.append(b'<< /Length ' + str(len(stream)).encode() + b' >>\nstream\n' + stream + b'\nendstream')
objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
pdf = bytearray(b'%PDF-1.4\n')
offsets = [0]
for i, obj in enumerate(objects, 1):
    offsets.append(len(pdf))
    pdf.extend(f'{i} 0 obj\n'.encode() + obj + b'\nendobj\n')
xref = len(pdf)
pdf.extend(f'xref\n0 {len(offsets)}\n0000000000 65535 f \n'.encode())
for offset in offsets[1:]:
    pdf.extend(f'{offset:010} 00000 n \n'.encode())
pdf.extend(f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF'.encode())
(out / 'pages.pdf').write_bytes(pdf)

rel_ns = 'http://schemas.openxmlformats.org/package/2006/relationships'
office_rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
types_ns = 'http://schemas.openxmlformats.org/package/2006/content-types'
with ZipFile(out / 'pages.docx', 'w', ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', f'<Types xmlns="{types_ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/officeDocument" Target="word/document.xml"/></Relationships>')
    page_break = '<w:r><w:br w:type="page"/></w:r>'
    paragraphs = ''.join(f'<w:p>{page_break if i else ""}<w:r><w:rPr><w:sz w:val="72"/></w:rPr><w:t>PAGE {i+1}</w:t></w:r></w:p>' for i in range(4))
    z.writestr('word/document.xml', f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>')

with ZipFile(out / 'pages.pptx', 'w', ZIP_DEFLATED) as z:
    overrides = ''.join(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' for i in range(1, 5))
    z.writestr('[Content_Types].xml', f'<Types xmlns="{types_ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>{overrides}</Types>')
    z.writestr('_rels/.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
    ids = ''.join(f'<p:sldId id="{255+i}" r:id="rId{i}"/>' for i in range(1, 5))
    z.writestr('ppt/presentation.xml', f'<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="{office_rel}"><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
    rels = ''.join(f'<Relationship Id="rId{i}" Type="{office_rel}/slide" Target="slides/slide{i}.xml"/>' for i in range(1, 5))
    z.writestr('ppt/_rels/presentation.xml.rels', f'<Relationships xmlns="{rel_ns}">{rels}</Relationships>')
    for i in range(1, 5):
        z.writestr(f'ppt/slides/slide{i}.xml', f'''<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Page"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6000000" cy="2000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="4800"/><a:t>PAGE {i}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>''')
# A document that never says where its pages end (as written by tools other than Word): long Korean
# body text, headings that keep with the next paragraph, a list with "no space between items", a tab
# stop with a dotted leader, a table longer than a page, a two-column continuous section, and a
# footer "PAGE / NUMPAGES" placed by a centred frame (as Word's "insert page number" does) with an unused even-page footer. The viewer has to lay all of that out itself.
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
sentence = '이 문단은 뷰어가 긴 본문을 스스로 쪽으로 나누는지 확인하는 시험 문장입니다. 분기 실적은 전년 같은 기간보다 늘었고 신규 고객도 함께 늘었습니다. '


def run(text, props=''):
    return f'<w:r>{props}<w:t xml:space="preserve">{text}</w:t></w:r>'


def para(text, style=None, extra=''):
    ppr = (f'<w:pStyle w:val="{style}"/>' if style else '') + extra
    return f'<w:p>{f"<w:pPr>{ppr}</w:pPr>" if ppr else ""}{run(text)}</w:p>'


def field(name, cached):
    return ('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
            f'<w:r><w:instrText xml:space="preserve"> {name} </w:instrText></w:r>'
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
            f'{run(cached)}<w:r><w:fldChar w:fldCharType="end"/></w:r>')


border = ''.join(f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>' for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
rows = ''.join('<w:tr>' + ''.join(f'<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>{para(f"행 {r:02d} 칸 {c}")}</w:tc>' for c in range(1, 4)) + '</w:tr>' for r in range(1, 61))
table = f'<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>{border}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>{rows}</w:tbl>'
page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>'
footers = '<w:footerReference w:type="default" r:id="rId3"/><w:footerReference w:type="even" r:id="rId4"/>'
body = ''.join([
    para('1. 긴 본문', '1'),
    ''.join(para(f'문단 {i:02d}. ' + sentence * 3) for i in range(1, 19)),
    para('2. 목록', '1'),
    ''.join(para(f'목록 항목 {i}', 'a6') for i in range(1, 7)),
    '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="8000"/></w:tabs></w:pPr>' + run('탭 항목') + '<w:r><w:tab/></w:r>' + run('1,200원') + '</w:p>',
    para('3. 긴 표', '1'),
    table,
    para('4. 2단 구역', '1'),
    # End of the first section; the next one continues on the same page in two columns.
    f'<w:p><w:pPr><w:sectPr>{footers}{page}</w:sectPr></w:pPr></w:p>',
    ''.join(para(f'둘째 구역 {i:02d}. ' + sentence * 2) for i in range(1, 5)),
    f'<w:sectPr><w:type w:val="continuous"/>{footers}{page}<w:cols w:num="2" w:space="425"/></w:sectPr>',
])
font = '<w:rFonts w:ascii="맑은 고딕" w:eastAsia="맑은 고딕" w:hAnsi="맑은 고딕"/>'
styles = f'''<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr>{font}<w:sz w:val="20"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:basedOn w:val="a"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="a6"><w:name w:val="List Paragraph"/><w:basedOn w:val="a"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style></w:styles>'''
footer_default = f'<w:ftr xmlns:w="{W}"><w:p><w:pPr><w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="center" w:y="1"/></w:pPr>{field("PAGE", "1")}{run(" / ")}{field("NUMPAGES", "1")}</w:p></w:ftr>'
footer_even = f'<w:ftr xmlns:w="{W}"><w:p/></w:ftr>'
with ZipFile(out / 'flow.docx', 'w', ZIP_DEFLATED) as z:
    part = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
    z.writestr('[Content_Types].xml', f'<Types xmlns="{types_ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="{part}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="{part}.styles+xml"/><Override PartName="/word/settings.xml" ContentType="{part}.settings+xml"/><Override PartName="/word/footer1.xml" ContentType="{part}.footer+xml"/><Override PartName="/word/footer2.xml" ContentType="{part}.footer+xml"/></Types>')
    z.writestr('_rels/.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr('word/_rels/document.xml.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="{office_rel}/settings" Target="settings.xml"/><Relationship Id="rId3" Type="{office_rel}/footer" Target="footer1.xml"/><Relationship Id="rId4" Type="{office_rel}/footer" Target="footer2.xml"/></Relationships>')
    z.writestr('word/document.xml', f'<w:document xmlns:w="{W}" xmlns:r="{office_rel}"><w:body>{body}</w:body></w:document>')
    z.writestr('word/styles.xml', styles)
    z.writestr('word/settings.xml', f'<w:settings xmlns:w="{W}"><w:defaultTabStop w:val="800"/></w:settings>')
    z.writestr('word/footer1.xml', footer_default)
    z.writestr('word/footer2.xml', footer_even)

# A document built the way office templates are (test procedures, manuals): a cover section with its
# own first-page footer and roman page numbers, sections that inherit header and footer, chapter
# headings that start a page by style (with Word's note of where the page began in the same run),
# sub-headings that take their list from the heading style, hidden numbered paragraphs that skip
# numbers, a second list continuing the first, fonts per script, narrowed characters, a linked
# character style that must not format the paragraph, and a table with a repeated header row.
def form_run(text, props=''):
    return f'<w:r>{f"<w:rPr>{props}</w:rPr>" if props else ""}<w:t xml:space="preserve">{text}</w:t></w:r>'


def form_para(text, style=None, ppr='', run_props='', hint=False):
    props = (f'<w:pStyle w:val="{style}"/>' if style else '') + ppr
    mark = '<w:lastRenderedPageBreak/>' if hint else ''
    return f'<w:p>{f"<w:pPr>{props}</w:pPr>" if props else ""}<w:r>{f"<w:rPr>{run_props}</w:rPr>" if run_props else ""}{mark}<w:t xml:space="preserve">{text}</w:t></w:r></w:p>'


# A picture stored as a Windows metafile (EMF), 200 x 100 px. Only the header is real: the viewer
# recognises the format by its signature and asks the app to draw it.
emf_bytes = bytes([1, 0, 0, 0, 88, 0, 0, 0]) + bytes(32) + b' EMF' + (0x10000).to_bytes(4, 'little') + (88).to_bytes(4, 'little') + (1).to_bytes(4, 'little') + bytes(32)
draw = 'http://schemas.openxmlformats.org/drawingml/2006'
emf_picture = (f'<w:p><w:r><w:drawing><wp:inline xmlns:wp="{draw}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1905000" cy="952500"/><wp:docPr id="1" name="metafile"/>'
               f'<a:graphic xmlns:a="{draw}/main"><a:graphicData uri="{draw}/picture"><pic:pic xmlns:pic="{draw}/picture"><pic:nvPicPr><pic:cNvPr id="1" name="metafile"/><pic:cNvPicPr/></pic:nvPicPr>'
               '<pic:blipFill><a:blip r:embed="rId7"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
               '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>')
form_page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>'
hidden = '<w:p><w:pPr><w:pStyle w:val="h2"/><w:rPr><w:vanish/></w:rPr></w:pPr></w:p>'
list2 = lambda text: form_para(text, None, '<w:numPr><w:ilvl w:val="2"/><w:numId w:val="2"/></w:numPr>')
head_row = '<w:tr><w:trPr><w:tblHeader/></w:trPr>' + ''.join(f'<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>{form_para(t)}</w:tc>' for t in ('머리글 행 구분', '머리글 행 내용')) + '</w:tr>'
body_rows = ''.join('<w:tr>' + ''.join(f'<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>{form_para(f"표행 {r:02d} 칸 {c}")}</w:tc>' for c in (1, 2)) + '</w:tr>' for r in range(1, 51))
form_table = f'<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>{border}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>{head_row}{body_rows}</w:tbl>'
form_body = ''.join([
    form_para('표지 제목'),
    f'<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:footerReference w:type="default" r:id="rId5"/><w:footerReference w:type="first" r:id="rId6"/>{form_page}<w:pgNumType w:fmt="lowerRoman" w:start="1"/><w:titlePg/></w:sectPr></w:pPr></w:p>',
    form_para('머리말 쪽'),
    form_para('머리말 본문입니다.'),
    f'<w:p><w:pPr><w:sectPr>{form_page}<w:pgNumType w:fmt="lowerRoman" w:start="1"/></w:sectPr></w:pPr></w:p>',
    form_para('첫째 장', 'h1', hint=True),
    form_para('첫째 절', 'h2'),
    hidden * 3,
    form_para('다섯째 절', 'h2'),
    list2('이어지는 목록 하나'),
    list2('이어지는 목록 둘'),
    '<w:p>' + form_run('한글Abc', '<w:rFonts w:ascii="Arial" w:eastAsia="바탕" w:hAnsi="Arial"/>') + '</w:p>',
    '<w:p>' + form_run('장평시험문장', '<w:w w:val="50"/>') + '</w:p>',
    '<w:p>' + form_run('장평시험문장') + '</w:p>',
    form_para('연결된 글자 스타일이 문단에 적용되면 안 됩니다', 'body'),
    emf_picture,
    emf_picture.replace('rId7', 'rId8').replace('name="metafile"', 'name="bitmap"').replace('id="1"', 'id="2"'),
    form_para('둘째 장', 'h1', hint=True),
    form_para('둘째 장의 첫 절', 'h2'),
    form_table,
    f'<w:sectPr><w:type w:val="continuous"/>{form_page}</w:sectPr>',
])
form_styles = f'''<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="맑은 고딕" w:eastAsia="맑은 고딕" w:hAnsi="맑은 고딕"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="h1"><w:name w:val="heading 1"/><w:basedOn w:val="a"/><w:pPr><w:pageBreakBefore/><w:keepNext/><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="h2"><w:name w:val="heading 2"/><w:basedOn w:val="h1"/><w:pPr><w:pageBreakBefore w:val="0"/><w:numPr><w:ilvl w:val="1"/></w:numPr><w:ind w:left="0"/></w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="pn"><w:name w:val="Page Number Frame"/><w:basedOn w:val="a"/><w:pPr><w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="page" w:x="5797" w:y="400"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="body"><w:name w:val="Body"/><w:basedOn w:val="a"/><w:link w:val="bodyChar"/></w:style>
<w:style w:type="character" w:styleId="bodyChar"><w:name w:val="Body Char"/><w:link w:val="body"/><w:rPr><w:sz w:val="40"/></w:rPr></w:style></w:styles>'''
levels = ''.join(f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:suff w:val="space"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/>{"<w:pPr><w:ind w:left=\"5000\"/></w:pPr>" if i == 1 else ""}</w:lvl>' for i, text in enumerate(('%1.', '%1.%2', '%1.%2.%3')))
overrides = ''.join(f'<w:lvlOverride w:ilvl="{i}"><w:startOverride w:val="1"/></w:lvlOverride>' for i in range(3))
form_numbering = f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>{levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/>{overrides}</w:num></w:numbering>'
with ZipFile(out / 'form.docx', 'w', ZIP_DEFLATED) as z:
    part = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
    overrides_xml = ''.join(f'<Override PartName="/word/{name}.xml" ContentType="{part}.{kind}+xml"/>' for name, kind in (('document', 'document.main'), ('styles', 'styles'), ('numbering', 'numbering'), ('settings', 'settings'), ('header1', 'header'), ('footer1', 'footer'), ('footer2', 'footer')))
    z.writestr('[Content_Types].xml', f'<Types xmlns="{types_ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="emf" ContentType="image/x-emf"/><Default Extension="png" ContentType="image/png"/>{overrides_xml}</Types>')
    z.writestr('_rels/.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/officeDocument" Target="word/document.xml"/></Relationships>')
    rels = ''.join(f'<Relationship Id="rId{i}" Type="{office_rel}/{kind}" Target="{target}"/>' for i, kind, target in ((1, 'styles', 'styles.xml'), (2, 'settings', 'settings.xml'), (3, 'numbering', 'numbering.xml'), (4, 'header', 'header1.xml'), (5, 'footer', 'footer1.xml'), (6, 'footer', 'footer2.xml'), (7, 'image', 'media/image1.emf'), (8, 'image', 'media/image2.png')))
    z.writestr('word/_rels/document.xml.rels', f'<Relationships xmlns="{rel_ns}">{rels}</Relationships>')
    z.writestr('word/media/image1.emf', emf_bytes)
    # An ordinary picture (1 x 1 px PNG): the viewer has to release its object URL when the document closes.
    z.writestr('word/media/image2.png', base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='))
    z.writestr('word/document.xml', f'<w:document xmlns:w="{W}" xmlns:r="{office_rel}"><w:body>{form_body}</w:body></w:document>')
    z.writestr('word/styles.xml', form_styles)
    z.writestr('word/numbering.xml', form_numbering)
    z.writestr('word/settings.xml', f'<w:settings xmlns:w="{W}"><w:defaultTabStop w:val="800"/></w:settings>')
    z.writestr('word/header1.xml', f'<w:hdr xmlns:w="{W}">{form_para("양식 머리글")}</w:hdr>')
    z.writestr('word/footer1.xml', f'<w:ftr xmlns:w="{W}"><w:p><w:pPr><w:pStyle w:val="pn"/><w:framePr w:wrap="around"/></w:pPr>{run("- ")}{field("PAGE", "1")}{run(" -")}</w:p>{form_para("바닥글 줄")}</w:ftr>')
    z.writestr('word/footer2.xml', f'<w:ftr xmlns:w="{W}">{form_para("표지 바닥글")}</w:ftr>')

# Spreadsheet viewer fixtures (xlsx-view.qa.mjs): a workbook as Excel writes it - values with their
# cached results, built-in and custom number formats, merged cells, hidden sheets, and a declared
# size (A1:XFD1048576) far larger than its content - and a CSV in the Korean legacy code page.
sheet_ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
def sheet_text(ref, value): return f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{value}</t></is></c>'
def sheet_number(ref, value, style=0): return f'<c r="{ref}" s="{style}"><v>{value}</v></c>'
def sheet_rows(rows): return ''.join(f'<row r="{r}">{cells}</row>' for r, cells in rows)
sheet_day = 46346  # 2026-11-20, a Friday
# Cell style n -> number format id (0 General, 3 #,##0, 14 short date, 22 date-time, 38 negative, 10 percent, 20 h:mm).
sheet_formats = [0, 3, 14, 22, 38, 164, 165, 10, 20]
sheet_custom = [(164, '[$-412]AM/PM\\ h:mm'), (165, 'yyyy/mm/dd\\(aaa\\)')]
long_note = '이 칸의 글자는 가장 넓은 열보다 길어서 끝이 말줄임표로 잘려 보입니다. ' * 2
sheets = [
    ('매출', None, 'A1:XFD1048576', ['A1:E1', 'A3:A4'], sheet_rows([
        (1, sheet_text('A1', '2026년 3분기 지역별 매출 현황')),
        (2, ''.join(sheet_text(f'{c}2', v) for c, v in zip('ABCDE', ['지역', '담당', '매출', '마감일', '비고']))),
        (3, sheet_text('A3', '수도권') + sheet_text('B3', '김민수') + sheet_number('C3', 12500000, 1) + sheet_number('D3', sheet_day, 2) + sheet_text('E3', long_note)),
        (4, sheet_text('B4', '이서연') + sheet_number('C4', 9800000, 1) + sheet_number('D4', sheet_day + 1, 2)),
        (5, sheet_text('A5', '영남권') + sheet_text('B5', '최유진') + sheet_number('C5', -1234, 4) + sheet_number('D5', sheet_day + 2, 2)),
        (6, sheet_text('A6', '합계') + '<c r="C6" s="1"><f>SUM(C3:C5)</f><v>22298766</v></c>'),
        (1048576, '<c r="XFD1048576" s="1"/>'),
    ])),
    ('서식', None, 'A1:B9', [], sheet_rows([
        (1, sheet_text('A1', '설명') + sheet_text('B1', '값')),
        (2, sheet_text('A2', '일시') + sheet_number('B2', sheet_day + 0.6046875, 3)),
        (3, sheet_text('A3', '오전오후') + sheet_number('B3', 0.604166666666667, 5)),
        (4, sheet_text('A4', '요일') + sheet_number('B4', sheet_day, 6)),
        (5, sheet_text('A5', '백분율') + sheet_number('B5', 0.1234, 7)),
        (6, sheet_text('A6', '오류') + '<c r="B6" t="e"><f>1/0</f><v>#DIV/0!</v></c>'),
        (7, sheet_text('A7', '논리') + '<c r="B7" t="b"><f>1=1</f><v>1</v></c>'),
        (8, sheet_text('A8', '소수') + '<c r="B8"><f>0.1+0.2</f><v>0.30000000000000004</v></c>'),
        (9, sheet_text('A9', '글자 숫자') + sheet_text('B9', '0012') + sheet_number('C9', 0.5, 8)),
    ])),
    ('오프셋', None, 'C5:D6', [], sheet_rows([(5, sheet_text('C5', '머리') + sheet_text('D5', 'D5')), (6, sheet_text('C6', 'C6') + sheet_number('D6', 100))])),
    ('숨김', 'hidden', 'A1', [], sheet_rows([(1, sheet_text('A1', '숨긴 시트'))])),
    ('매우숨김', 'veryHidden', 'A1', [], sheet_rows([(1, sheet_text('A1', '매우 숨긴 시트'))])),
    ('빈시트', None, 'A1', [], ''),
    ('긴병합', None, 'A1:B200', ['A1:A60'], sheet_rows([(r, (sheet_text('A1', '세로 병합') if r == 1 else '') + sheet_number(f'B{r}', r * 1000, 1)) for r in range(1, 201)])),
    ('아주 긴 한글 시트 이름 2026년 결산', None, 'A1', [], sheet_rows([(1, sheet_text('A1', '끝'))])),
]
with ZipFile(out / 'sheet.xlsx', 'w', ZIP_DEFLATED) as z:
    part = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
    z.writestr('[Content_Types].xml', f'<Types xmlns="{types_ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{part}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="{part}.styles+xml"/>' + ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{part}.worksheet+xml"/>' for i in range(1, len(sheets) + 1)) + '</Types>')
    z.writestr('_rels/.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
    z.writestr('xl/workbook.xml', f'<workbook xmlns="{sheet_ns}" xmlns:r="{office_rel}"><sheets>' + ''.join(f'<sheet name="{name}" sheetId="{i}"' + (f' state="{state}"' if state else '') + f' r:id="rId{i}"/>' for i, (name, state, *_) in enumerate(sheets, 1)) + '</sheets></workbook>')
    z.writestr('xl/_rels/workbook.xml.rels', f'<Relationships xmlns="{rel_ns}">' + ''.join(f'<Relationship Id="rId{i}" Type="{office_rel}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in range(1, len(sheets) + 1)) + f'<Relationship Id="rId99" Type="{office_rel}/styles" Target="styles.xml"/></Relationships>')
    z.writestr('xl/styles.xml', f'<styleSheet xmlns="{sheet_ns}"><numFmts count="{len(sheet_custom)}">' + ''.join(f'<numFmt numFmtId="{i}" formatCode="{code}"/>' for i, code in sheet_custom) + '</numFmts><fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' + f'<cellXfs count="{len(sheet_formats)}">' + ''.join(f'<xf numFmtId="{i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' for i in sheet_formats) + '</cellXfs></styleSheet>')
    for i, (name, state, dimension, merges, data) in enumerate(sheets, 1):
        merged = f'<mergeCells count="{len(merges)}">' + ''.join(f'<mergeCell ref="{ref}"/>' for ref in merges) + '</mergeCells>' if merges else ''
        z.writestr(f'xl/worksheets/sheet{i}.xml', f'<worksheet xmlns="{sheet_ns}"><dimension ref="{dimension}"/><sheetData>{data}</sheetData>{merged}</worksheet>')
(out / 'names-cp949.csv').write_bytes('이름,코드,지수,날짜,수식,번호,비고\r\n김민수,0012,1e5,2026-11-20,=1+1,1234567890123456,"쉼표, 포함"\r\n이서연,0007,2E3,2026/11/20,+82-10-1234-5678,010-1234-5678,"줄바꿈\n값"\r\n'.encode('cp949'))
# PDF layout fixtures (pdf-layout.qa.mjs). layout.pdf: pages of different sizes (portrait, landscape, one
# much wider than the others) followed by enough pages to scroll far away, and a Korean line in a font
# that is NOT embedded: it names the predefined CMap UniKS-UCS2-H, which the viewer has to supply to
# pdf.js. layout-two.pdf: one portrait and one landscape page, the case in which fitting a page can make
# a horizontal scrollbar come and go.
def layout_pdf(name, sizes):
    korean = '한글 비내장 글꼴'.encode('utf-16-be').hex().upper()
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        ('<< /Type /Pages /Count %d /Kids [%s] >>' % (len(sizes), ' '.join(f'{7 + i * 2} 0 R' for i in range(len(sizes))))).encode(),
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        b'<< /Type /Font /Subtype /Type0 /BaseFont /Dotum /Encoding /UniKS-UCS2-H /DescendantFonts [5 0 R] >>',
        b'<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Dotum /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor 6 0 R /DW 1000 >>',
        b'<< /Type /FontDescriptor /FontName /Dotum /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
    ]
    for i, (width, height) in enumerate(sizes):
        objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {8 + i * 2} 0 R >>'.encode())
        stream = f'BT /F1 36 Tf 60 {height - 80} Td (PAGE {i + 1}) Tj ET'
        if i == 0:
            stream += f' BT /F2 28 Tf 60 {height - 160} Td <{korean}> Tj ET'
        objects.append(b'<< /Length ' + str(len(stream)).encode() + b' >>\nstream\n' + stream.encode() + b'\nendstream')
    data = bytearray(b'%PDF-1.4\n')
    offsets = []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data.extend(f'{i} 0 obj\n'.encode() + obj + b'\nendobj\n')
    xref = len(data)
    data.extend(f'xref\n0 {len(offsets) + 1}\n0000000000 65535 f \n'.encode())
    for offset in offsets:
        data.extend(f'{offset:010} 00000 n \n'.encode())
    data.extend(f'trailer\n<< /Size {len(offsets) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF'.encode())
    (out / name).write_bytes(data)


layout_pdf('layout.pdf', [(595, 842), (842, 595), (1600, 600)] + [(595, 842)] * 37)
layout_pdf('layout-two.pdf', [(595, 842), (842, 595)])
# Decks for the PowerPoint viewer check (pptx-view.qa.mjs): a theme, a master whose date, footer and
# slide-number placeholders use idx 2-4 (as PowerPoint's own masters do), a "two content" layout whose
# second body is idx 2, "Wingdings 3" bullets, shrunk text, an East Asian font, an automatic number;
# plus files that must open (a media entry above 32 MiB) or be explained (a zip bomb,
# a deck without slides, a password-protected file, which is an OLE file and not a zip).
PML = 'http://schemas.openxmlformats.org/presentationml/2006/main'
DML = 'http://schemas.openxmlformats.org/drawingml/2006/main'
px_ns = f'xmlns:a="{DML}" xmlns:r="{office_rel}" xmlns:p="{PML}"'
px_tree = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
px_color = '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'


def px_xfrm(box):
    return f'<a:xfrm><a:off x="{box[0]}" y="{box[1]}"/><a:ext cx="{box[2]}" cy="{box[3]}"/></a:xfrm>' if box else ''


def px_para(text, size=0, fonts='', para=''):
    sized = f' sz="{size}"' if size else ''
    return f'<a:p>{para}<a:r><a:rPr lang="ko-KR"{sized}>{fonts}</a:rPr><a:t>{text}</a:t></a:r></a:p>'


def px_shape(number, name, kind, box, paragraphs, body='<a:bodyPr/>', levels=''):
    # A shape without a placeholder is a text box with its own rectangle.
    box_only = '' if kind else ' txBox="1"'
    geometry = '' if kind else '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="{number}" name="{name}"/><p:cNvSpPr{box_only}/><p:nvPr>{kind}</p:nvPr></p:nvSpPr>'
            f'<p:spPr>{px_xfrm(box)}{geometry}</p:spPr><p:txBody>{body}<a:lstStyle>{levels}</a:lstStyle>{paragraphs}</p:txBody></p:sp>')


px_small = '<a:lvl1pPr algn="r"><a:defRPr sz="900"/></a:lvl1pPr>'
px_fonts = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Hang" typeface="맑은 고딕"/>'
px_fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
px_line = '<a:ln w="9525">' + px_fill + '</a:ln>'
px_theme = (f'<a:theme xmlns:a="{DML}" name="QA"><a:themeElements><a:clrScheme name="QA"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
            '<a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>'
            + ''.join(f'<a:accent{i}><a:srgbClr val="{c}"/></a:accent{i}>' for i, c in enumerate(('2563EB', 'DC2626', '16A34A', 'CA8A04', '9333EA', '0891B2'), 1))
            + '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>'
            f'<a:fontScheme name="QA"><a:majorFont>{px_fonts}</a:majorFont><a:minorFont>{px_fonts}</a:minorFont></a:fontScheme>'
            f'<a:fmtScheme name="QA"><a:fillStyleLst>{px_fill * 3}</a:fillStyleLst><a:lnStyleLst>{px_line * 3}</a:lnStyleLst>'
            f'<a:effectStyleLst>{"<a:effectStyle><a:effectLst/></a:effectStyle>" * 3}</a:effectStyleLst><a:bgFillStyleLst>{px_fill * 3}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>')
px_bullet = '<a:buFont typeface="Wingdings 3"/><a:buChar char="&#xF075;"/>'
px_master = (f'<p:sldMaster {px_ns}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>{px_tree}'
             + px_shape(2, 'Title', '<p:ph type="title"/>', (838200, 365125, 10515600, 1325563), px_para('제목'), '<a:bodyPr anchor="ctr"/>')
             + px_shape(3, 'Body', '<p:ph type="body" idx="1"/>', (838200, 1825625, 10515600, 4351338), px_para('본문'))
             + px_shape(4, 'Date', '<p:ph type="dt" sz="half" idx="2"/>', (838200, 6356350, 2743200, 365125), px_para('2026-01-01'), levels=px_small)
             + px_shape(5, 'Footer', '<p:ph type="ftr" sz="quarter" idx="3"/>', (4038600, 6356350, 4114800, 365125), px_para('바닥글'), levels=px_small)
             + px_shape(6, 'Number', '<p:ph type="sldNum" sz="quarter" idx="4"/>', (8610600, 6356350, 2743200, 365125), px_para('1'), levels=px_small)
             + '</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
             '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles>'
             f'<p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4000">{px_color}<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/></a:defRPr></a:lvl1pPr></p:titleStyle>'
             f'<p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900" algn="l">{px_bullet}<a:defRPr sz="2400">{px_color}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr>'
             f'<a:lvl2pPr marL="685800" indent="-342900" algn="l">{px_bullet}<a:defRPr sz="2000">{px_color}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl2pPr></p:bodyStyle>'
             f'<p:otherStyle><a:lvl1pPr algn="l"><a:defRPr sz="1800">{px_color}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>')
px_layout = (f'<p:sldLayout {px_ns} type="twoObj"><p:cSld name="Two Content"><p:spTree>{px_tree}'
             + px_shape(2, 'Title', '<p:ph type="title"/>', None, px_para('제목'))
             + px_shape(3, 'Left', '<p:ph sz="half" idx="1"/>', (838200, 1825625, 5181600, 4351338), px_para('왼쪽'))
             + px_shape(4, 'Right', '<p:ph sz="half" idx="2"/>', (6172200, 1825625, 5181600, 4351338), px_para('오른쪽'))
             + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>')
px_long = '넘치는 글은 글자 크기와 줄 간격을 줄여서 상자 안에 맞춥니다. ' * 5
px_slides = [
    px_shape(2, 'Title', '<p:ph type="title"/>', None, px_para('콘텐츠 2개'))
    + px_shape(3, 'Left', '<p:ph sz="half" idx="1"/>', None, px_para('왼쪽 첫째') + px_para('왼쪽 둘째', para='<a:pPr lvl="1"/>'))
    + px_shape(4, 'Right', '<p:ph sz="half" idx="2"/>', None, px_para('오른쪽 첫째') + px_para('오른쪽 둘째')),
    px_shape(2, 'Shrunk', '', (838200, 457200, 5000000, 1900000), px_para(px_long, 1800),
             '<a:bodyPr wrap="square"><a:normAutofit fontScale="85000" lnSpcReduction="20000"/></a:bodyPr>')
    + px_shape(3, 'Fonts', '', (838200, 2700000, 9000000, 600000), px_para('한글은 궁서 Latin Arial', 2400, '<a:latin typeface="Arial"/><a:ea typeface="궁서"/>'), '<a:bodyPr wrap="square"/>')
    + px_shape(4, 'Numbers', '', (838200, 3600000, 9000000, 1200000), ''.join(px_para(f'번호 항목 {i}', 2000, para='<a:pPr marL="457200" indent="-457200"><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>') for i in (1, 2)), '<a:bodyPr wrap="square"/>'),
    px_shape(2, 'Page', '', (838200, 457200, 6000000, 2000000), px_para('PAGE 3', 4800)),
]


def px_deck(name, slides, extra=None):
    part = 'application/vnd.openxmlformats-officedocument.presentationml'
    count = range(1, len(slides) + 1)
    with ZipFile(out / name, 'w', ZIP_DEFLATED) as z:
        overrides = ''.join(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="{part}.slide+xml"/>' for i in count)
        z.writestr('[Content_Types].xml', f'<Types xmlns="{types_ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/octet-stream"/>'
                   f'<Override PartName="/ppt/presentation.xml" ContentType="{part}.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="{part}.slideMaster+xml"/>'
                   f'<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="{part}.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>{overrides}</Types>')
        z.writestr('_rels/.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
        ids = ''.join(f'<p:sldId id="{255 + i}" r:id="rId{i + 2}"/>' for i in count)
        z.writestr('ppt/presentation.xml', f'<p:presentation {px_ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>{f"<p:sldIdLst>{ids}</p:sldIdLst>" if ids else ""}<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
        z.writestr('ppt/_rels/presentation.xml.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="{office_rel}/theme" Target="theme/theme1.xml"/>'
                   + ''.join(f'<Relationship Id="rId{i + 2}" Type="{office_rel}/slide" Target="slides/slide{i}.xml"/>' for i in count) + '</Relationships>')
        z.writestr('ppt/theme/theme1.xml', px_theme)
        z.writestr('ppt/slideMasters/slideMaster1.xml', px_master)
        z.writestr('ppt/slideMasters/_rels/slideMaster1.xml.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="{office_rel}/theme" Target="../theme/theme1.xml"/></Relationships>')
        z.writestr('ppt/slideLayouts/slideLayout1.xml', px_layout)
        z.writestr('ppt/slideLayouts/_rels/slideLayout1.xml.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>')
        for i, shapes in enumerate(slides, 1):
            z.writestr(f'ppt/slides/slide{i}.xml', f'<p:sld {px_ns}><p:cSld><p:spTree>{px_tree}{shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>')
            z.writestr(f'ppt/slides/_rels/slide{i}.xml.rels', f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{office_rel}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>')
        if extra:
            z.writestr('ppt/media/big.bin', bytes(extra))


px_deck('view.pptx', px_slides)
px_deck('view-large.pptx', px_slides[:2], 34 * 1024 * 1024)   # one entry above the renderer's 32 MiB default
px_deck('view-bomb.pptx', px_slides[:1], 96 * 1024 * 1024)    # 96 MiB out of a file of about 100 KB
px_deck('view-empty.pptx', [])
(out / 'view-encrypted.pptx').write_bytes(bytes.fromhex('d0cf11e0a1b11ae1') + bytes(1016) + 'EncryptionInfo'.encode('utf-16-le') + bytes(100) + 'EncryptedPackage'.encode('utf-16-le') + bytes(2048))
print(f'Generated PDF, DOCX, PPTX fixtures in {out}')
