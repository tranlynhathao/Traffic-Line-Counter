# Diagrams

| File | What it shows |
|---|---|
| `make_overview.py` | Writes the draw.io source; edit the layout here |
| `overview.drawio`, `overview.svg` | Training, the page in the browser, and the check against reference counts |

The export has an opaque white background, so it reads in GitHub's dark mode too. Rebuild it after a change:

```bash
python docs/diagrams/make_overview.py
drawio -x -f svg --theme light -b 10 -o docs/diagrams/overview.svg docs/diagrams/overview.drawio
```

Icons in `icons/` come from [Tabler Icons](https://tabler.io/icons) 3.31.0 (MIT).
