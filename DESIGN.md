---
name: Traffic counter
description: The road is the stage; yellow paint is the only accent, and it always means "counted".
colors:
  asphalt: "#3d4247"
  asphalt-deep: "#2b2f33"
  asphalt-edge: "#5b6167"
  paint: "#ffc52e"
  chalk: "#f7f8f7"
  chalk-quiet: "#cfd3d5"
  kerb: "#c8372d"
  missed-on-dark: "#ff8f7a"
  ink: "#1c1f22"
  ink-quiet: "#565d63"
  pavement: "#f1f2f0"
  rule: "#cfd2d0"
typography:
  title: { fontFamily: "Barlow Semi Condensed", fontSize: 30px, fontWeight: 700, lineHeight: 1.15 }
  heading: { fontFamily: "Barlow Semi Condensed", fontSize: 28px, fontWeight: 700, lineHeight: 1.2 }
  plate: { fontFamily: "Barlow Semi Condensed", fontSize: 26px, fontWeight: 700, lineHeight: 1 }
  body: { fontFamily: "Barlow", fontSize: 17px, fontWeight: 400, lineHeight: 1.5 }
rounded: { control: 6px }
spacing: { gap: "clamp(16px, 2.2vw, 32px)" }
---

# Design

## Idea
One line painted on the road does all the work. It crosses the video, and what passes under it is laid out below as a strip: one slice of road per frame, along time. Every number on the page can be checked against the picture of the vehicle it stands for.

## Rules
- **Yellow means counted.** The line, the box of a vehicle just counted, its number on the strip and the total. Detected but uncounted vehicles have a thin white outline. No colour per class.
- **Red means wrong.** A vehicle the page missed, or a count with no vehicle in the reference count. Dashed and labelled, so that it also reads without colour.
- **Counts look like number plates:** white plates per class, a yellow one for the total, as on Vietnamese private and commercial vehicles.
- **Dark road, light pavement.** Everything that runs is on asphalt; everything that was measured is on the light part, below a red and white kerb.
- Direction arrows are turned to the real direction on the screen. There are no words such as "in" and "out", which would depend on the street.

## Strip
- An upright line gives upright vehicles, so the first sample has one. The strip starts a little above the line because vehicles are taller than the road.
- On a phone the strip keeps its proportions and scrolls, instead of squeezing the vehicles.
- It is also the timeline: a click jumps to that moment.

## Behaviour
- Count, pause, restart, a second line, CSV. Line ends are dragged or moved with the arrow keys (Shift for larger steps).
- Moving a line clears its count and the comparison with the reference count, which belong to the old position.
- On a slow machine the video slows down and the page says so.
