# Dynamic Text Resizer

A Figma plugin designed for scalable localization workflows. It lets designers lock a master text layer's bounding box and font size rules into a Master Component, then auto-fit localized component instances without overflowing or clipping their target area.

**Why It Exists:** Translating concise source copy into languages with longer word lengths, such as German or Spanish, often causes text to wrap onto extra lines, clip inside tight containers, or break card alignment across multi-market layouts. Dynamic Text Resizer solves this by locking target dimensions and font guardrails onto a Master Component, then stepping down font sizes across selected component instances until translated copy fits within the target height without dropping below a readable minimum size.

<img width="1606" height="758" alt="Screenshot 2026-12-12 115626" src="https://github.com/user-attachments/assets/5449da2f-495b-4a0d-bd84-599a3e91e60e" />
<img width="1668" height="1222" alt="Screenshot 2026-12-12 115603" src="https://github.com/user-attachments/assets/95494988-ec4e-4e23-9de1-7e942236429a" />
<img width="1382" height="718" alt="Screenshot 2026-12-12 115338" src="https://github.com/user-attachments/assets/6e7ec4e5-ab80-41e1-a1a3-6b6468097f8c" />


## Workflow

1. **Setup Mode (1 Text Layer Selected):**
   - Select a master text layer on the canvas.
   - Inspect its live detected dimensions and current max font size in the proportional **Target Bounds & Visual Guardrail** preview.
   - Configure **Minimum Size**, **Resize Step** (`px` or `%`), **Re-run on Master**, and **Auto-Close on Success**.
   - Click **Lock & Create Master** to convert the layer into a Master Component and save constraints to its plugin metadata.

2. **Correction Mode (1+ Component Instances Selected):**
   - Duplicate the Master Component into localized variants and swap in translated copy.
   - Select the instances and click **Run Bulk Auto-Fit** to iteratively reduce font size until text fits within the saved target height or reaches the minimum font floor.

## Local Setup & Build

```bash
npm install
npm run build
```

To load in Figma Desktop:
1. Open **Plugins -> Development -> Import plugin from manifest...**
2. Select `manifest.json` from this repository.
