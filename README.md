# FlatVignettingTuner

A [PixInsight](https://pixinsight.com) PJSR script that interactively
re-tunes the strength of an already-applied per-channel flat correction
(RGB or luminance) on a calibrated view, without redoing calibration from
raw frames.

## Description

FlatVignettingTuner lets you retroactively dial an already-applied
per-channel flat-field correction weaker or stronger, without going back to
the original raw frames and recalibrating.

For each channel, the tool computes:

<p align="center"><em>result = original &times; flat / (flat + offset)</em></p>

where *flat* is the *same, normalized* flat frame used during the view's
original calibration. If that holds, this is algebraically equivalent to
having divided by *(flat + offset)* instead of *flat* in the first
place — i.e. it lets you tune the strength of the correction after the
fact. An offset of `0` leaves the channel unchanged; a small positive or
negative offset weakens or strengthens the residual vignetting correction
respectively.

The tool works on either a color (RGB) or a mono (luminance) target view.
Selecting a color view enables the `R`, `G`, `B` flat pickers and offset
sliders; selecting a mono view enables the `L` flat picker and offset
slider instead — whichever set applies is chosen automatically from the
selected view's color mode.

An optional radial vignette mask blends the fully-corrected result with the
original toward the image edges, full correction at the centre — for when
a single offset over- or under-corrects the corners relative to the
centre. This uses PixInsight's own window mask mechanism (a weighted
average of old and new pixel values for any process run against a masked,
mask-enabled view), not a change to the correction formula itself.

## Introduction

A correctly-calibrated flat should leave a science frame with a flat
background. A flat that over- or under-corrects typically leaves a
residual radial pattern instead. FlatVignettingTuner does not attempt to
detect this automatically; rather, it gives you a live, stretched preview
so you can judge the residual pattern by eye while sliding each channel's
offset, and only commits the change to the real view once you're
satisfied.

All correction and preview computation is driven by `PixelMath` (per
channel: `$T*flat/(flat+offset)`) and, for the preview only, a
`HistogramTransformation` bake of a standard unlinked auto-stretch — the
same median/MAD/MTF computation behind PixInsight's own Screen Transfer
Function auto-stretch button. The real target view is only ever touched by
the **Apply to Target View** action; everything else runs against a
downsampled scratch copy for a fast, responsive preview.

## Requirements

- PixInsight 1.9.4 or later (V8 JavaScript runtime).
- The calibrated target view and its flat(s) already open — R/G/B flats for
  a color target, or an L (luminance) flat for a mono target.

## Installation

### Via PixInsight's update repository system

1. In PixInsight, open **Resources > Updates > Manage Repositories**.
2. Add this repository URL:
   ```
   https://raw.githubusercontent.com/mcgillca/FlatVignettingTuner/main/updates/
   ```
3. Run **Resources > Updates > Check for Updates** and install the
   FlatVignettingTuner package. This installs both the script (under
   `Script > FlatCorrection > Flat Vignetting Tuner`) and its reference
   documentation (reachable from the script dialog's **Browse
   Documentation** button).

This repository is currently unsigned — PixInsight may show an
unverified/untrusted warning when you add it.

### Manual install

Download `FlatVignettingTuner.js` and `PreviewControl.jsh` and place them
together in a scripts folder (e.g. via **Script > Feature Scripts**, or
`Script Editor > File > Open` to run directly with F9).

## Usage

### Basic workflow

1. Open the calibrated target view (RGB or mono) and its per-channel
   flat(s) in PixInsight, then run the script.
2. Select the **Target view**. The R/G/B or L flat controls enable
   automatically depending on whether it's color or mono.
3. Select each flat manually, or click **Auto-detect Flats** to find them
   by naming convention (views containing "flat", case-insensitively,
   ending in `_R`, `_G`, `_B`, `_L` or `_Lum` after a separator — e.g.
   `MasterFlat_R`, `MasterFlat_Lum`).
4. Drag the offset slider(s) and watch the live preview update.
5. Optionally enable **Radial vignette mask** and adjust **Mask radius** if
   the correction looks right at the centre but over- or under-corrects
   the corners — the dashed circle on the preview marks the mask's radius.
6. Optionally check **Boosted stretch** to exaggerate faint gradients,
   **Show original** to compare against the uncorrected view, or pick a
   single **Preview channel** (color targets only) to inspect one channel
   in isolation.
7. Click **Apply to Target View** (the green checkmark icon) to commit the
   current offsets to the real view. This runs as a normal process on that
   view, so it can be undone with Ctrl+Z like any other operation.

### New Instance

Drag the blue triangle icon to the workspace or an icon area to save the
current offsets and checkbox states as a reusable instance. Re-running that
instance restores those values (view selections are not saved, since they
are session-specific).

## Parameters

| Parameter | Description |
|---|---|
| **Target view** | The calibrated view to correct — either a color (RGB) or mono (luminance) image. |
| **R / G / B flat** | The same, normalized red/green/blue flat views used in the target view's original calibration. Only enabled when the target view is color. Each must be a mono image with the same pixel dimensions as the target view. |
| **L flat** | The same, normalized luminance flat view used in the target view's original calibration. Only enabled when the target view is mono. Must be a mono image with the same pixel dimensions as the target view. |
| **R / G / B / L offset** | A small value, in the range [-0.1, 0.1] with three-decimal precision, added to the corresponding channel's flat before re-dividing. Zero leaves that channel unchanged. |
| **Radial vignette mask** | Blends the fully-corrected result with the original, uncorrected pixels using a centred Gaussian mask — full correction at the image centre, fading toward the original toward the edges. Uses PixInsight's own mask mechanism (a weighted average of old and new pixel values), not a change to the correction formula itself. |
| **Mask radius** | The radial vignette mask's Gaussian falloff radius, as a fraction [0.2, 3.0] of the image's centre-to-corner distance. Smaller values confine the correction more tightly to the centre; larger values taper more gently and reach further toward the edges. The dashed circle on the preview marks this radius, where the blend is about 61% corrected. |
| **Live update while dragging** | When checked, the preview recomputes automatically (at most twice a second) while a slider is being dragged. When unchecked, use the **Update Preview** button instead. |
| **Boosted stretch** | Applies a stronger auto-stretch to the preview (a higher target background level than the normal stretch) to make faint residual gradients easier to see. Does not affect the actual correction. |
| **Show original** | Displays the unmodified target view, stretched the same way, instead of the corrected result — for a quick before/after comparison. The offset sliders have no effect while this is checked. |
| **Preview channel** | For a color target view only: shows a single R, G or B channel of the corrected/original result instead of the full color composite, to inspect one channel's correction in isolation. |

## Files

- `FlatVignettingTuner.js` — the script.
- `PreviewControl.jsh` — embedded pan/zoom preview widget, reused unmodified
  from PixInsight's own bundled `Toolbox/PixInsightToolsPreviewControl.jsh`.
- `FlatVignettingTuner.pidoc` — PIDoc source for the script's reference
  documentation (this README is adapted from it); compile with PixInsight's
  Documentation Compiler (`Script > Utilities > Documentation Compiler`) to
  generate the HTML page wired up to the script's "Browse Documentation"
  icon.
- `updates/` — the PixInsight update-repository package (see Installation
  above).

## PJSR development notes

If you're writing your own PixInsight script against the newer V8-based
runtime, [`PJSR_NOTES.md`](PJSR_NOTES.md) collects a number of
engine-migration gotchas, PixelMath/masking/preview patterns, and the
(quite obscure) `#feature-id` requirements for a working "Browse
Documentation" button and update-repository package — most of it
reverse-engineered against PixInsight's own bundled scripts rather than
documented anywhere.
