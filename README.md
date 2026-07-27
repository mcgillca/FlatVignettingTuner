# FlatVignettingTuner

A [PixInsight](https://pixinsight.com) PJSR script that lets you interactively
re-tune the strength of an already-applied per-channel flat correction (RGB
or luminance) on a calibrated view, without redoing calibration from raw
frames.

A correctly-calibrated flat should leave a science frame with a flat
background. A flat that over- or under-corrects typically leaves a residual
radial pattern instead. FlatVignettingTuner gives you a live, stretched
preview so you can judge the residual pattern by eye while sliding each
channel's offset, and only commits the change to the real view once you're
satisfied.

## How it works

For each channel:

```
result = original × flat / (flat + offset)
```

where `flat` is the *same, normalized* flat frame used during the view's
original calibration. If that holds, this is algebraically equivalent to
having divided by `(flat + offset)` instead of `flat` in the first place —
i.e. it lets you tune the strength of the correction after the fact. An
offset of `0` leaves the channel unchanged; a small positive or negative
offset weakens or strengthens the residual vignetting correction
respectively.

An optional radial vignette mask blends the fully-corrected result with the
original toward the image edges (full correction at the centre), using
PixInsight's own window-mask mechanism — useful when a single offset
over- or under-corrects the corners relative to the centre.

## Requirements

- PixInsight 1.9.4 or later (V8 JavaScript runtime).
- The calibrated target view and its flat(s) already open — R/G/B flats for
  a color target, or an L (luminance) flat for a mono target.

## Usage

1. Load `FlatVignettingTuner.js` in PixInsight's Script Editor and run it
   (F9), or install it under a scripts folder to run via
   `Script > FlatCorrection > Flat Vignetting Tuner`.
2. Select the target view and its flat(s) (or click **Auto-detect Flats**).
3. Drag the offset slider(s) and watch the live preview update.
4. Optionally enable the radial vignette mask, toggle boosted stretch or
   show-original for inspection, or isolate a single R/G/B channel.
5. Click **Apply to Target View** to commit the current offsets. This runs
   as a normal process, so `Ctrl+Z` undoes it.

## Files

- `FlatVignettingTuner.js` — the script.
- `PreviewControl.jsh` — embedded pan/zoom preview widget, reused unmodified
  from PixInsight's own bundled `Toolbox/PixInsightToolsPreviewControl.jsh`.
- `FlatVignettingTuner.pidoc` — PIDoc source for the script's reference
  documentation; compile with PixInsight's Documentation Compiler
  (`Script > Utilities > Documentation Compiler`) to generate the HTML page
  wired up to the script's "Browse Documentation" icon.
