"""Write overview.drawio: training, the page in the browser, and the check against reference counts.

python docs/diagrams/make_overview.py
"""

import base64
from html import escape
from pathlib import Path

HERE = Path(__file__).parent
INK, PAINT, GREY, SUN = "#1C1F22", "#FFC52E", "#ECEDEB", "#FFF1C7"
FONT = "fontFamily=Helvetica;"
cells = []


def cell(name, value, style, x, y, w, h):
    cells.append(
        f'<mxCell id="{name}" value="{escape(value, quote=True)}" style="{style}" vertex="1" '
        f'parent="1"><mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>'
    )


def icon(name, file, x, y, size=34):
    svg = (HERE / "icons" / f"{file}.svg").read_text().replace("currentColor", INK)
    data = base64.b64encode(svg.encode()).decode()
    style = f"shape=image;imageAspect=1;aspect=fixed;image=data:image/svg+xml,{data};"
    cell(name, "", style, x, y, size, size)


def node(name, file, title, lines, x, y, w=172, h=136, focal=False):
    fill, width = (PAINT, 2) if focal else ("#FFFFFF", 1.5)
    text = f"<b>{title}</b><br><span style='font-size:14.5px'>{'<br>'.join(lines)}</span>"
    style = (
        f"rounded=1;arcSize=6;whiteSpace=wrap;html=1;fillColor={fill};strokeColor={INK};"
        f"strokeWidth={width};{FONT}fontColor={INK};fontSize=17;align=center;verticalAlign=top;"
        "spacingTop=46;spacingLeft=4;spacingRight=4;"
    )
    cell(name, text, style, x, y, w, h)
    icon(f"{name}-icon", file, x + w / 2 - 17, y + 11)


def lane(name, title, x, y, w, h, fill):
    style = (
        f"rounded=1;arcSize=3;html=1;fillColor={fill};strokeColor=none;{FONT}fontColor={INK};"
        "fontSize=17;fontStyle=1;align=left;verticalAlign=top;spacingLeft=14;spacingTop=8;"
    )
    cell(name, title, style, x, y, w, h)


def arrow(source, target, points):
    (ax, ay), (bx, by) = points
    style = (
        "edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;endFill=1;endSize=7;"
        f"strokeColor={INK};strokeWidth=2;"
        f"exitX={ax};exitY={ay};exitDx=0;exitDy=0;entryX={bx};entryY={by};entryDx=0;entryDy=0;"
    )
    cells.append(
        f'<mxCell id="{source}-{target}" style="{style}" edge="1" parent="1" source="{source}" '
        f'target="{target}"><mxGeometry relative="1" as="geometry"/></mxCell>'
    )


X = [24, 220, 416, 612, 808]
RIGHT, DOWN = ((1, 0.5), (0, 0.5)), ((0.5, 1), (0.5, 0))

lane("train", "Once, on a GPU", 10, 10, 584, 190, GREY)
node("images", "traffic-lights", "UVH-26", ["street camera images,", "six vehicle groups"], 24, 48)
node("tune", "adjustments", "Fine-tuning", ["D-FINE detector,", "pretrained on COCO"], 220, 48)
node("onnx", "file-code", "ONNX model", ["downloaded once,", "then kept in cache"], 416, 48)

lane("browser", "In the visitor's browser", 10, 240, 984, 196, SUN)
cell(
    "private",
    "the video never leaves this computer",
    f"text;html=1;align=left;verticalAlign=top;spacing=0;{FONT}fontColor={INK};fontSize=16;",
    416,
    252,
    400,
    24,
)
node("video", "video", "Video", ["a sample, a file", "or the camera"], X[0], 284)
node("detect", "scan", "Detector", ["ONNX Runtime Web,", "WebGPU or WASM"], X[1], 284)
node("track", "route", "Tracker", ["one identity per", "vehicle over time"], X[2], 284)
node(
    "count",
    "separator-vertical",
    "Line counter",
    ["where the wheels", "cross the line"],
    X[3],
    284,
    focal=True,
)
node("show", "photo", "Tally and strip", ["each count with the", "vehicle's picture"], X[4], 284)

lane("check", "Accuracy check", 402, 476, 592, 190, GREY)
node("hand", "eye", "Reference count", ["every crossing with", "time and direction"], X[2], 514)
node("score", "checklist", "Matching", ["one to one: hits,", "missed and extra"], X[3], 514)
node("result", "chart-bar", "Results", ["shown on the page,", "vehicle by vehicle"], X[4], 514)

arrow("images", "tune", RIGHT)
arrow("tune", "onnx", RIGHT)
cells.append(
    f'<mxCell id="onnx-detect" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;'
    f"endFill=1;endSize=7;strokeColor={INK};strokeWidth=2;exitX=0.5;exitY=1;exitDx=0;exitDy=0;"
    'entryX=0.5;entryY=0;entryDx=0;entryDy=0;" edge="1" parent="1" source="onnx" target="detect">'
    '<mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="502" y="220"/>'
    '<mxPoint x="306" y="220"/></Array></mxGeometry></mxCell>'
)
for a, b in (("video", "detect"), ("detect", "track"), ("track", "count"), ("count", "show")):
    arrow(a, b, RIGHT)
arrow("hand", "score", RIGHT)
arrow("score", "result", RIGHT)
arrow("count", "score", DOWN)

(HERE / "overview.drawio").write_text(
    '<mxfile host="drawio"><diagram id="overview" name="Overview"><mxGraphModel dx="1004" dy="676" '
    'grid="0" page="1" pageScale="1" pageWidth="1004" pageHeight="676" background="#FFFFFF" '
    f'math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>{"".join(cells)}</root>'
    "</mxGraphModel></diagram></mxfile>\n"
)
