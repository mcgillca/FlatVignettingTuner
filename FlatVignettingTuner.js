#engine v8
// FlatVignettingTuner.js
//
// Interactively re-tune the strength of an already-applied per-channel flat
// correction on a calibrated target view — RGB (R/G/B flats) or mono/
// luminance (L flat) — without redoing calibration from raw frames.
//
// For each channel: result = original * flat / (flat + offset)
//
// If `flat` is the SAME (normalized) flat used during the original
// calibration, this is algebraically equivalent to having divided by
// (flat + offset) instead of flat in the first place — i.e. it lets you
// dial the correction weaker or stronger after the fact. offset = 0 leaves
// the channel unchanged.
//
// Usage: Script Editor > load this file > Execute (F9), or drop it into
// a scripts folder and run via Script > Flat Vignetting Tuner.
//
// Requires: the target view and its flat(s) already open in PixInsight,
// all with matching pixel dimensions — R/G/B flats for a color target,
// or an L flat for a mono target.

// The explicit "FlatVignettingTuner :" id prefix (not just the bare menu
// path) is required for Dialog.browseScriptDocumentation("FlatVignettingTuner")
// to find doc/scripts/FlatVignettingTuner/FlatVignettingTuner.html — every
// bundled PixInsight script that calls browseScriptDocumentation uses this
// explicit-id form, with the id matching its browseScriptDocumentation
// argument exactly; without it, the call returns false even when the doc
// file is correctly installed on disk (confirmed independently on the
// PixInsight development forum, "New script - adding documentation",
// Apr 2026 — Eric Gagne hit the identical symptom, browseScriptDocumentation
// returning false with the file present, fixed by restructuring so the
// script's own install path matched its registered id).
// Adding the id prefix alone wasn't enough (still failed live-tested via
// an installed update-repository package) — the menu display name
// ("Flat Vignetting Tuner") also had spaces in it, and every one of the 15
// bundled scripts that successfully call browseScriptDocumentation has
// zero spaces anywhere in their entire #feature-id line, not just before
// the colon. Not yet confirmed which specifically was the fix (id prefix,
// no spaces, or both together) — applied both, pending the user's next
// live test.
#feature-id    FlatVignettingTuner : FlatCorrection > FlatVignettingTuner

#feature-info  Retune the strength of an existing per-channel flat \
               correction by adding a small offset to each channel's flat \
               before re-dividing, with a live preview.

// Guards against running on an incompatible (pre-V8) PixInsight version —
// the official pattern from Juan Conejero's V8 porting guide.
CoreApplication.ensureMinimumVersion(1, 9, 4);

// NumericControl.jsh (and Sizer.jsh, which it pulls in) are no longer
// included: under the new V8-based engine, HorizontalSizer/VerticalSizer/
// NumericControl/etc. are already native global classes, and re-declaring
// them from the legacy .jsh shim throws "already declared". The headers
// below are safe to keep — they're pure #define macros (preprocessor
// text substitution), not class declarations, so nothing to collide with.
#include <pjsr/FrameStyle.jsh>
#include <pjsr/PenStyle.jsh>
#include <pjsr/SampleType.jsh>
#include <pjsr/StdButton.jsh>
#include <pjsr/StdIcon.jsh>
#include <pjsr/TextAlign.jsh>

// Local file (not a <pjsr/...> core header) — resolved relative to this
// script's own directory. Reused unmodified from PixInsight's own bundled
// Toolbox scripts; see PreviewControl.jsh for details.
#include "PreviewControl.jsh"

#define OFFSET_MIN        -0.1
#define OFFSET_MAX         0.1
#define OFFSET_PRECISION   3
#define PREVIEW_ID           "FlatVignettingTuner_preview"
#define PREVIEW_ORIGINAL_ID  "FlatVignettingTuner_previewOriginal"
// Extracted single-channel views get one scratch window per
// (corrected/original x R/G/B) combination — see channelWindowId() — so
// switching back and forth between any of them, once each has been viewed
// once, is instant rather than re-running PixelMath every time.

// Live preview runs on a downsampled copy of the target view + flat(s),
// capped to this many pixels on the longer side, cached and only rebuilt
// when the selected source views actually change. Full resolution is only
// ever used for the real "Apply to Target View" commit. PixelMath cost
// scales with pixel count, and was the dominant per-tick cost during
// live dragging (~620ms on
// a full-res frame) — this cuts that roughly in proportion to the pixel
// count reduction.
#define PREVIEW_MAX_DIM        1000
#define CACHE_TARGET_ID        "FlatVignettingTuner_cacheTarget"
#define CACHE_RFLAT_ID         "FlatVignettingTuner_cacheRFlat"
#define CACHE_GFLAT_ID         "FlatVignettingTuner_cacheGFlat"
#define CACHE_BFLAT_ID         "FlatVignettingTuner_cacheBFlat"
#define CACHE_LFLAT_ID         "FlatVignettingTuner_cacheLFlat"
#define CACHE_MASK_ID          "FlatVignettingTuner_cacheMask"
#define APPLY_MASK_ID          "FlatVignettingTuner_applyMask"

#define NORMAL_SHADOWS_CLIP   -2.8
#define NORMAL_TARGET_BKG      0.25
#define BOOSTED_SHADOWS_CLIP   -2.8
#define BOOSTED_TARGET_BKG      0.5

// Radial vignette mask: expressed as a fraction of the image's centre-to-
// corner distance (its half-diagonal), not raw pixels, so the same value
// means the same relative falloff shape regardless of the actual image
// resolution the mask image gets rendered at (the downsampled preview
// cache vs. the full-res target view have different pixel dimensions —
// see buildRadialMaskExpression()).
#define VIGNETTE_RADIUS_MIN       0.2
#define VIGNETTE_RADIUS_MAX       3.0
#define VIGNETTE_RADIUS_DEFAULT   1.0
#define VIGNETTE_RADIUS_PRECISION 2

// ─── Auto-stretch, baked into pixel data ───────────────────────────────────
// Same median/MAD/MTF computation as PixInsight's own STF auto button, but
// applied via a real HistogramTransformation instead of a screen-only STF —
// a screen-only ScreenTransferFunction + view.window.applyColorTransformation
// did not visibly stretch the rendered preview bitmap, so this bakes the
// stretch permanently into the (throwaway, scratch-copy) view's pixel data
// instead, matching the doAutoStretch() pattern in PixInsight's own bundled
// CombineHaToRGB.js. Never call this on the real target view — only on a
// disposable preview copy.
//
// Note the per-channel tuple order here is [c0, m, c1, r0, r1] — different
// from ScreenTransferFunction's [c0, c1, m, r0, r1].

function bakeStretch(view, shadowsClipping, targetBackground) {
   var isColor = view.image.isColor;
   var n = isColor ? 3 : 1;

   var median = view.computeOrFetchProperty("Median");
   var mad = view.computeOrFetchProperty("MAD");
   mad.mul(1.4826); // coherent with a normal distribution

   // H is [R, G, B, RGB/K, alpha]. For a color image each channel's curve
   // goes in its own R/G/B slot (0/1/2), leaving RGB/K (3) at identity —
   // confirmed against CombineHaToRGB.js's unlinked doAutoStretch(). For a
   // mono image there is no R/G/B — the single channel is only read from
   // the RGB/K slot (3); writing to slot 0 (as if it were "R") is silently
   // ignored, confirmed against AdP/AutoStretch.js's HardApply().
   var A = [[0, 0.5, 1, 0, 1], [0, 0.5, 1, 0, 1], [0, 0.5, 1, 0, 1], [0, 0.5, 1, 0, 1]];
   for (var c = 0; c < n; ++c) {
      var c0 = (1 + mad.at(c) != 1)
         ? Math.range(median.at(c) + shadowsClipping * mad.at(c), 0.0, 1.0)
         : 0.0;
      var m = Math.mtf(targetBackground, median.at(c) - c0);
      A[isColor ? c : 3] = [c0, m, 1, 0, 1];
   }

   var H = new HistogramTransformation;
   H.H = A;
   H.executeOn(view);
}

// ─── Core correction math ──────────────────────────────────────────────────

function buildChannelExpression(flatId, offset) {
   var lit = offset.toFixed(6);
   // Guard against a near-zero flat or a near-zero (flat + offset).
   return "iif((" + flatId + "+(" + lit + "))<1.0e-6, $T, " +
          "$T*" + flatId + "/(" + flatId + "+(" + lit + ")))";
}

// ─── Radial vignette mask ───────────────────────────────────────────────────
// Applied as a real PixInsight window mask (ImageWindow.mask/.maskEnabled),
// not baked into the PixelMath expression — PixInsight's own masking engine
// blends new_pixel = mask*processed + (1-mask)*original for ANY process run
// on a masked, mask-enabled window (confirmed via several of PixInsight's
// own bundled scripts, e.g. NBStarColorsFromRGB.js's
// `view.window.mask = m; view.window.maskEnabled = true; <run process>;
// view.window.maskEnabled = false;` pattern), which is exactly the
// weighted-average-of-old-and-new behaviour wanted here — unlike the
// earlier approach of multiplying the offset itself by a mask value before
// the division, which changed the correction non-linearly instead of
// linearly blending fully-corrected against original pixels. A first
// attempt using the offset-multiplication approach unbalanced the
// centre/edge correction too much; this is the correct mechanism.
// maskEnabled/maskInverted/maskVisible/maskMode live on ImageWindow, NOT
// View, despite some bundled scripts naming an ImageWindow variable
// "...View" (e.g. StarHaloReducer.js's data.targetView is actually an
// ImageWindow) — confirmed against the local PJSR reference doc at
// doc/pjsr/objects/ImageWindow/ImageWindow.html.

// Builds a PixelMath expression for a centred Gaussian falloff, valued
// (0, 1] — 1 at the image centre, tapering toward (but never exactly
// reaching) 0 at the edges/corners. width/height are the PIXEL dimensions
// of whatever image this mask is about to be used against — the
// downsampled preview cache and the real full-resolution target have
// different dimensions, so this must be rebuilt for each, not cached or
// shared. cx/cy/twoSigma2 are baked in as literal numbers, matching the
// pattern PixInsight's own bundled ImageInsert.js uses for x()/y()
// pixel-coordinate comparisons (x()/y() themselves confirmed as real
// PixelMath functions returning pixel coordinates via ImageInsert.js and
// BatchPreprocessing/BPP-Operations.js).
// radiusFraction is expressed relative to the image's half-diagonal
// (centre-to-corner distance): it's the Gaussian's sigma, so the mask
// value at exactly that radius is ~0.61, at 2x that radius ~0.14, etc.
function buildRadialMaskExpression(width, height, radiusFraction) {
   var cx = width / 2;
   var cy = height / 2;
   var halfDiagonal = Math.sqrt(cx * cx + cy * cy);
   var sigma = Math.max(1e-6, radiusFraction * halfDiagonal);
   var twoSigma2 = 2 * sigma * sigma;
   return "exp(-((x()-" + cx.toFixed(3) + ")*(x()-" + cx.toFixed(3) + ")+" +
          "(y()-" + cy.toFixed(3) + ")*(y()-" + cy.toFixed(3) + "))/" +
          twoSigma2.toFixed(6) + ")";
}

// Renders the mask expression above into an actual mono scratch image at
// the given dimensions, reusing/replacing the window at targetId — this is
// the image that gets assigned to some other window's .mask property.
function buildRadialMaskWindow(width, height, radiusFraction, targetId) {
   closeWindowById(targetId);
   var w = new ImageWindow(width, height, 1, 32, true, false, targetId);
   var P = new PixelMath;
   P.expression = buildRadialMaskExpression(width, height, radiusFraction);
   P.expression1 = "";
   P.expression2 = "";
   P.expression3 = "";
   P.useSingleExpression = true;
   P.symbols = "";
   P.generateOutput = true;
   P.singleThreaded = false;
   P.optimization = true;
   P.use64BitWorkingImage = false;
   P.rescale = false;
   P.truncate = true;
   P.truncateLower = 0;
   P.truncateUpper = 1;
   P.createNewImage = false;
   P.executeOn(w.mainView);
   return w;
}

// Enables/refreshes or disables imageWindow's mask for exactly the duration
// of one masked operation — imageWindow must be an ImageWindow (has
// .mask/.maskEnabled/.maskInverted; a View does not — use view.window).
// Always explicitly sets maskEnabled either way (not just when turning it
// on) since imageWindow may be a reused scratch window whose mask state
// leaked over from a previous call (e.g. the mask was on then got
// unchecked) — leaving stale mask/maskEnabled state from before is exactly
// the kind of bug this codebase has already been bitten by elsewhere
// (see pjsr_v8_engine_gotchas.md).
function setRadialMask(imageWindow, enabled, width, height, radiusFraction, maskId) {
   if (enabled) {
      var maskWindow = buildRadialMaskWindow(width, height, radiusFraction, maskId);
      imageWindow.mask = maskWindow;
      imageWindow.maskInverted = false;
      imageWindow.maskEnabled = true;
   } else {
      imageWindow.maskEnabled = false;
   }
}

function closeWindowById(id) {
   var w = ImageWindow.windowById(id);
   if (!w.isNull)
      w.forceClose();
}

// Window id for one cached (corrected/original x R/G/B) channel extraction.
function channelWindowId(stateTag, channelIndex) {
   return "FlatVignettingTuner_channel_" + stateTag + "_" + channelIndex;
}

function closePreviewWindow() {
   closeWindowById(PREVIEW_ID);
   closeWindowById(PREVIEW_ORIGINAL_ID);
   var states = ["corrected", "original"];
   for (var s = 0; s < states.length; ++s)
      for (var c = 1; c <= 3; ++c)
         closeWindowById(channelWindowId(states[s], c));
}

// Extracts a single channel out of colorView into a new mono scratch
// window, via PixelMath's $T[index] syntax — the same pattern used in
// PixInsight's own bundled CombineRGBAndNarrowband.js (extractOIII() etc.).
function extractChannel(colorView, channelIndex, targetId) {
   closeWindowById(targetId);
   var P = new PixelMath;
   P.expression = "$T[" + channelIndex + "]";
   P.useSingleExpression = true;
   P.symbols = "";
   P.generateOutput = true;
   P.singleThreaded = false;
   P.optimization = true;
   P.use64BitWorkingImage = false;
   P.rescale = false;
   P.truncate = true;
   P.truncateLower = 0;
   P.truncateUpper = 1;
   P.createNewImage = true;
   P.showNewImage = false;
   P.newImageId = targetId;
   P.newImageColorSpace = PixelMath.Gray;
   P.newImageSampleFormat = PixelMath.SameAsTarget;
   P.executeOn(colorView);
   return ImageWindow.windowById(targetId);
}

function closeCacheWindows() {
   closeWindowById(CACHE_TARGET_ID);
   closeWindowById(CACHE_RFLAT_ID);
   closeWindowById(CACHE_GFLAT_ID);
   closeWindowById(CACHE_BFLAT_ID);
   closeWindowById(CACHE_LFLAT_ID);
   closeWindowById(CACHE_MASK_ID);
   closeWindowById(APPLY_MASK_ID);
}

// Ensures a scratch window exists at targetId with the same geometry as
// sourceImage, and resets its pixel data to a fresh copy of sourceImage —
// reusing the window across calls (rather than destroying/recreating it)
// unless its size doesn't match (first call, or a different source image).
function resetScratchWindow(sourceImage, targetId) {
   var w = ImageWindow.windowById(targetId);
   var needsFresh = w.isNull ||
      w.mainView.image.width != sourceImage.width ||
      w.mainView.image.height != sourceImage.height;
   if (needsFresh) {
      closeWindowById(targetId);
      w = new ImageWindow(
         sourceImage.width, sourceImage.height, sourceImage.numberOfChannels,
         sourceImage.bitsPerSample, sourceImage.sampleType == SampleType_Real,
         sourceImage.isColor, targetId
      );
   }
   w.mainView.beginProcess(UndoFlag.NoSwapFile);
   w.mainView.image.assign(sourceImage);
   w.mainView.endProcess();
   return w;
}

// Duplicates sourceView into a new scratch window under targetId, shrinking
// it (preserving aspect ratio) if either dimension exceeds maxDim. Used to
// build the cheap-to-process preview copies of the target view and flats.
function downsampleView(sourceView, maxDim, targetId) {
   var image = sourceView.image;
   closeWindowById(targetId);
   var w = new ImageWindow(
      image.width, image.height, image.numberOfChannels, image.bitsPerSample,
      image.sampleType == SampleType_Real, image.isColor, targetId
   );
   w.mainView.beginProcess(UndoFlag.NoSwapFile);
   w.mainView.image.assign(image);
   w.mainView.endProcess();

   var scale = Math.min(1, maxDim / Math.max(image.width, image.height));
   if (scale < 1) {
      var R = new Resample;
      R.absoluteMode = Resample.ForceWidthAndHeight;
      R.mode = Resample.AbsolutePixels;
      R.interpolation = Resample.BicubicSpline;
      R.clampingThreshold = 0.3;
      R.xSize = Math.max(1, Math.round(image.width * scale));
      R.ySize = Math.max(1, Math.round(image.height * scale));
      R.executeOn(w.mainView, false);
   }
   return w;
}

// Runs the three-channel PixelMath expression in place on rgbView. Both
// callers (live preview and the final Apply) always operate on an existing
// view — the preview path resets its scratch window's pixel data itself
// (see updatePreview) rather than having PixelMath create a fresh window.
function runPixelMathRGB(rgbView, rFlatId, gFlatId, bFlatId, rOffset, gOffset, bOffset) {
   var P = new PixelMath;
   // Channel mapping for useSingleExpression=false: expression->ch0 (R),
   // expression1->ch1 (G), expression2->ch2 (B). expression3 would be a
   // 4th/alpha channel, which an RGB image doesn't have.
   P.expression = buildChannelExpression(rFlatId, rOffset);
   P.expression1 = buildChannelExpression(gFlatId, gOffset);
   P.expression2 = buildChannelExpression(bFlatId, bOffset);
   P.expression3 = "";
   P.useSingleExpression = false;
   P.symbols = "";
   P.generateOutput = true;
   P.singleThreaded = false;
   P.optimization = true;
   P.use64BitWorkingImage = false;
   P.rescale = false;
   P.truncate = true;
   P.truncateLower = 0;
   P.truncateUpper = 1;
   P.createNewImage = false;
   P.executeOn(rgbView);
}

// Same idea, single channel — for a mono (luminance) target view.
function runPixelMathMono(monoView, flatId, offset) {
   var P = new PixelMath;
   P.expression = buildChannelExpression(flatId, offset);
   P.expression1 = "";
   P.expression2 = "";
   P.expression3 = "";
   P.useSingleExpression = true;
   P.symbols = "";
   P.generateOutput = true;
   P.singleThreaded = false;
   P.optimization = true;
   P.use64BitWorkingImage = false;
   P.rescale = false;
   P.truncate = true;
   P.truncateLower = 0;
   P.truncateUpper = 1;
   P.createNewImage = false;
   P.executeOn(monoView);
}

// ─── Small UI helpers ───────────────────────────────────────────────────────

function errorBox(message) {
   (new MessageBox(message, "Flat Vignetting Tuner", StdIcon_Error, StdButton_Ok)).execute();
}

function labeledRow(label, control) {
   var row = new HorizontalSizer;
   row.spacing = 6;
   row.add(label);
   row.add(control, 100);
   return row;
}

// ViewList.currentView returns a real (non-null) "null view" placeholder
// object when nothing is selected, not JS null/undefined — so a plain
// truthiness check (`if (view)`) is always true and isn't enough; the
// actual signal is the .isNull property. Matches the isValidView() helper
// pattern used in PixInsight's own bundled NarrowbandHueCombination.js.
function isValidView(v) {
   return v != null && !v.isNull;
}

// Strips color views out of an already-populated ViewList, leaving only
// mono ones — flats must always be mono (R/G/B or L), and ViewList has no
// built-in "mono only" filter. Matches the populate-then-remove pattern
// PixInsight's own bundled scripts use for view lists (e.g.
// NarrowbandHueCombination.js's populateViewList()).
function removeColorViews(viewList) {
   var windows = ImageWindow.windows;
   for (var i = 0; i < windows.length; ++i) {
      if (windows[i].mainView.image.isColor)
         viewList.remove(windows[i].mainView);
   }
}

// Looks for an open view whose id contains "flat" (case-insensitive) and
// ends with one of the given suffixes after a separator, e.g.
// "MasterFlat_R", "Flat-G", "flat B", "MasterFlat_Lum". Tries each suffix
// in order and returns the first match. Requires "flat" in the name and an
// explicit separator before the suffix, so it won't accidentally grab an
// unrelated view (e.g. a light frame) just because its id happens to end
// in a matching letter. Returns null (leave it to the user) if nothing
// matches any suffix.
function findFlatViewForChannel(suffixes) {
   var windows = ImageWindow.windows;
   for (var s = 0; s < suffixes.length; ++s) {
      var re = new RegExp("flat.*[_\\-\\s]" + suffixes[s] + "$", "i");
      for (var i = 0; i < windows.length; ++i) {
         if (re.test(windows[i].mainView.id))
            return windows[i].mainView;
      }
   }
   return null;
}

// ─── Dialog ─────────────────────────────────────────────────────────────────

class FlatVignettingTunerDialog extends Dialog {
constructor() {
   super();

   var dialog = this;

   this.windowTitle = "Flat Vignetting Tuner";
   this.userResizable = true;

   this.infoLabel = new Label(this);
   this.infoLabel.frameStyle = FrameStyle_Box;
   this.infoLabel.margin = 4;
   this.infoLabel.wordWrapping = true;
   this.infoLabel.useRichText = true;
   this.infoLabel.text =
      "<p>Pick the calibrated target view — RGB or mono (luminance) — and " +
      "its <b>same, normalized</b> flat(s) used in its original calibration: " +
      "R/G/B for a color view, L for a mono view. Each slider adds a small " +
      "offset to that channel's flat before re-dividing:</p>" +
      "<p><b>result = original &times; flat / (flat + offset)</b></p>" +
      "<p>Offset 0 leaves the channel unchanged.</p>";

   // ── View pickers ──
   // excludeIdentifiersPattern filters out this script's own scratch/cache
   // windows (all sharing the "FlatVignettingTuner_" prefix) so they never
   // show up as pickable views — must be set before getAll() so it applies
   // when the list is actually populated.
   this.targetLabel = new Label(this);
   this.targetLabel.text = "Target view:";
   this.targetLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;
   this.targetViewList = new ViewList(this);
   this.targetViewList.excludeIdentifiersPattern = "^FlatVignettingTuner_";
   this.targetViewList.getAll();
   this.targetViewList.onViewSelected = function(view) {
      dialog.updateChannelModeUI();
   };

   // Flats must always be mono, so each of these four pickers is filtered
   // down to mono views only right after populating. Order is L/R/G/B
   // throughout the UI, matching the traditional LRGB imaging order.
   this.lFlatLabel = new Label(this);
   this.lFlatLabel.text = "L flat:";
   this.lFlatLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;
   this.lFlatViewList = new ViewList(this);
   this.lFlatViewList.excludeIdentifiersPattern = "^FlatVignettingTuner_";
   this.lFlatViewList.getAll();
   removeColorViews(this.lFlatViewList);

   this.rFlatLabel = new Label(this);
   this.rFlatLabel.text = "R flat:";
   this.rFlatLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;
   this.rFlatViewList = new ViewList(this);
   this.rFlatViewList.excludeIdentifiersPattern = "^FlatVignettingTuner_";
   this.rFlatViewList.getAll();
   removeColorViews(this.rFlatViewList);

   this.gFlatLabel = new Label(this);
   this.gFlatLabel.text = "G flat:";
   this.gFlatLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;
   this.gFlatViewList = new ViewList(this);
   this.gFlatViewList.excludeIdentifiersPattern = "^FlatVignettingTuner_";
   this.gFlatViewList.getAll();
   removeColorViews(this.gFlatViewList);

   this.bFlatLabel = new Label(this);
   this.bFlatLabel.text = "B flat:";
   this.bFlatLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;
   this.bFlatViewList = new ViewList(this);
   this.bFlatViewList.excludeIdentifiersPattern = "^FlatVignettingTuner_";
   this.bFlatViewList.getAll();
   removeColorViews(this.bFlatViewList);

   this.autoDetectFlatsButton = new PushButton(this);
   this.autoDetectFlatsButton.text = "Auto-detect Flats";
   this.autoDetectFlatsButton.toolTip =
      "Looks for open views with 'flat' in the name ending in _R/_G/_B/_L " +
      "or _Lum (e.g. MasterFlat_R, MasterFlat_Lum) and selects them " +
      "automatically.";
   this.autoDetectFlatsButton.onClick = function() {
      dialog.autoDetectFlats();
   };

   this.autoDetectFlats = function() {
      var r = findFlatViewForChannel(["r"]);
      var g = findFlatViewForChannel(["g"]);
      var b = findFlatViewForChannel(["b"]);
      var l = findFlatViewForChannel(["l", "lum"]);
      if (r) dialog.rFlatViewList.currentView = r;
      if (g) dialog.gFlatViewList.currentView = g;
      if (b) dialog.bFlatViewList.currentView = b;
      if (l) dialog.lFlatViewList.currentView = l;
      if (!r || !g || !b || !l) {
         Console.writeln("Auto-detect: " +
            (r ? "R found (" + r.id + ")" : "R not found") + ", " +
            (g ? "G found (" + g.id + ")" : "G not found") + ", " +
            (b ? "B found (" + b.id + ")" : "B not found") + ", " +
            (l ? "L found (" + l.id + ")" : "L not found") +
            ". Pick any missing ones manually.");
      }
   };

   // ── Offset sliders (slider + editable numeric field, 3 decimal places) ──
   // Order is L/R/G/B, matching the traditional LRGB imaging order.
   this.lOffsetControl = new NumericControl(this);
   this.lOffsetControl.label.text = "L offset:";
   this.lOffsetControl.setRange(OFFSET_MIN, OFFSET_MAX);
   this.lOffsetControl.slider.setRange(0, 2000);
   this.lOffsetControl.setPrecision(OFFSET_PRECISION);
   this.lOffsetControl.setValue(0);

   this.rOffsetControl = new NumericControl(this);
   this.rOffsetControl.label.text = "R offset:";
   this.rOffsetControl.setRange(OFFSET_MIN, OFFSET_MAX);
   this.rOffsetControl.slider.setRange(0, 2000);
   this.rOffsetControl.setPrecision(OFFSET_PRECISION);
   this.rOffsetControl.setValue(0);

   this.gOffsetControl = new NumericControl(this);
   this.gOffsetControl.label.text = "G offset:";
   this.gOffsetControl.setRange(OFFSET_MIN, OFFSET_MAX);
   this.gOffsetControl.slider.setRange(0, 2000);
   this.gOffsetControl.setPrecision(OFFSET_PRECISION);
   this.gOffsetControl.setValue(0);

   this.bOffsetControl = new NumericControl(this);
   this.bOffsetControl.label.text = "B offset:";
   this.bOffsetControl.setRange(OFFSET_MIN, OFFSET_MAX);
   this.bOffsetControl.slider.setRange(0, 2000);
   this.bOffsetControl.setPrecision(OFFSET_PRECISION);
   this.bOffsetControl.setValue(0);

   // Live updates during dragging are driven by previewTimer (below) polling
   // a state key at a fixed interval, not by onValueUpdated firing on every
   // drag tick — NumericControl fires that on every tiny step (as small as
   // 0.01), which was too frequent for a ~600ms recompute to keep up with.
   // The timer coalesces rapid changes into one recompute per interval.

   // ── Radial vignette mask ──
   // A single centred Gaussian mask (see buildRadialMaskExpression()),
   // applied as a real PixInsight window mask (see setRadialMask()) —
   // blends the fully-corrected result with the original toward the edges,
   // full correction at the centre. Unlike boostedCheck/showOriginalCheck
   // this genuinely changes the applied correction, not just how the
   // preview is displayed, so toggling/dragging it must invalidate the
   // correction cache the same way the offset sliders do (see
   // getUIStateKey()/_correctedKey below).
   this.maskCheck = new CheckBox(this);
   this.maskCheck.text = "Radial vignette mask";
   this.maskCheck.checked = true;
   this.maskCheck.toolTip =
      "Blends the fully-corrected result with the original, uncorrected " +
      "pixels using a centred Gaussian mask — full correction at the " +
      "image centre, fading toward the original toward the edges — for " +
      "when a single offset over- or under-corrects the corners relative " +
      "to the centre. Uses PixInsight's own mask mechanism (a weighted " +
      "average of old and new pixel values), not a change to the " +
      "correction formula itself. The dashed circle on the preview marks " +
      "the mask's radius (where the blend is about 61% corrected).";
   this.maskCheck.onCheck = function(checked) {
      dialog.radiusControl.enabled = checked;
      dialog.previewControl.forceRedraw();
      dialog.updatePreview(true); // silent — a checkbox toggle isn't "run this now"
   };

   this.radiusControl = new NumericControl(this);
   this.radiusControl.label.text = "Mask radius:";
   this.radiusControl.setRange(VIGNETTE_RADIUS_MIN, VIGNETTE_RADIUS_MAX);
   this.radiusControl.slider.setRange(0, 2000);
   this.radiusControl.setPrecision(VIGNETTE_RADIUS_PRECISION);
   this.radiusControl.setValue(VIGNETTE_RADIUS_DEFAULT);
   this.radiusControl.toolTip =
      "Gaussian falloff radius, as a fraction of the image's centre-to-" +
      "corner distance. Smaller = correction more confined to the centre; " +
      "larger = a gentler taper that reaches further toward the edges.";

   // Enables the R/G/B flat/offset controls and disables L (or vice versa)
   // depending on whether the currently selected target view is color or
   // mono. Called on target-view selection change, and once up front to
   // reflect whatever ViewList happens to default to.
   this.updateChannelModeUI = function() {
      var targetView = dialog.targetViewList.currentView;
      var isColor = isValidView(targetView) ? targetView.image.isColor : true;

      dialog.rFlatLabel.enabled = isColor;
      dialog.rFlatViewList.enabled = isColor;
      dialog.gFlatLabel.enabled = isColor;
      dialog.gFlatViewList.enabled = isColor;
      dialog.bFlatLabel.enabled = isColor;
      dialog.bFlatViewList.enabled = isColor;
      dialog.rOffsetControl.enabled = isColor;
      dialog.gOffsetControl.enabled = isColor;
      dialog.bOffsetControl.enabled = isColor;

      dialog.lFlatLabel.enabled = !isColor;
      dialog.lFlatViewList.enabled = !isColor;
      dialog.lOffsetControl.enabled = !isColor;

      dialog.channelLabel.enabled = isColor;
      dialog.channelCombo.enabled = isColor;
   };

   // ── Options ──
   this.liveUpdateCheck = new CheckBox(this);
   this.liveUpdateCheck.text = "Live update while dragging";
   this.liveUpdateCheck.checked = true;
   this.liveUpdateCheck.toolTip =
      "Uncheck to only recompute via the Update Preview button.";

   this.boostedCheck = new CheckBox(this);
   this.boostedCheck.text = "Boosted stretch (exaggerate faint gradients)";
   this.boostedCheck.checked = false;
   this.boostedCheck.onCheck = function(checked) {
      dialog.updatePreview(true); // silent — a checkbox toggle isn't "run this now"
   };

   this.showOriginalCheck = new CheckBox(this);
   this.showOriginalCheck.text = "Show original (uncorrected)";
   this.showOriginalCheck.checked = false;
   this.showOriginalCheck.toolTip =
      "Toggle to compare against the unmodified target view, stretched the " +
      "same way — the offset sliders have no effect while this is checked.";
   this.showOriginalCheck.onCheck = function(checked) {
      dialog.updatePreview(true); // silent — a checkbox toggle isn't "run this now"
   };

   // Only meaningful for a color target — extracts and shows a single
   // channel from the already-corrected+stretched composite (see
   // extractChannel()) rather than changing the correction/stretch math.
   // Disabled for a mono target in updateChannelModeUI().
   this.channelLabel = new Label(this);
   this.channelLabel.text = "Preview channel:";
   this.channelLabel.textAlignment = TextAlign_Right | TextAlign_VertCenter;
   this.channelCombo = new ComboBox(this);
   this.channelCombo.addItem("RGB");
   this.channelCombo.addItem("R");
   this.channelCombo.addItem("G");
   this.channelCombo.addItem("B");
   this.channelCombo.currentItem = 0;
   this.channelCombo.toolTip =
      "Show a single R/G/B channel instead of the full color composite.";
   this.channelCombo.onItemSelected = function(index) {
      dialog.updatePreview(true); // silent — a selection isn't "run this now"
   };

   // ── Buttons ──
   // Icons match PixInsight's own standard process-dialog set (used the
   // same way by many of its bundled scripts, not just registered
   // Processes — e.g. ImageInsert.js, DrawSignature.js), for visual
   // consistency with the rest of PixInsight's UI.
   this.newInstanceButton = new ToolButton(this);
   this.newInstanceButton.icon = this.scaledResource(":/process-interface/new-instance.png");
   this.newInstanceButton.setScaledFixedSize(24, 24);
   this.newInstanceButton.toolTip =
      "New Instance — drag onto the workspace or a process icon area to " +
      "save the current offsets and options as a reusable icon.";
   this.newInstanceButton.onMousePress = function() {
      this.hasFocus = true;
      dialog.exportParameters();
      this.pushed = false;
      dialog.newInstance();
   };

   // These two stay labeled PushButtons — they're actions specific to this
   // tool, not part of PixInsight's standard process-dialog trio below.
   this.updateButton = new PushButton(this);
   this.updateButton.text = "Update Preview";
   this.updateButton.icon = this.scaledResource(":/icons/find.png");
   this.updateButton.onClick = function() {
      dialog.updatePreview();
   };

   this.resetButton = new PushButton(this);
   this.resetButton.text = "Reset Offsets";
   this.resetButton.icon = this.scaledResource(":/icons/reload.png");
   this.resetButton.onClick = function() {
      dialog.rOffsetControl.setValue(0);
      dialog.gOffsetControl.setValue(0);
      dialog.bOffsetControl.setValue(0);
      dialog.lOffsetControl.setValue(0);
      dialog.updatePreview();
   };

   // Icon-only, matching PixInsight's standard process-dialog bottom bar
   // (e.g. NBColourMapper's own New Instance/Apply/Cancel trio) rather
   // than labeled buttons with an icon attached.
   this.applyButton = new ToolButton(this);
   this.applyButton.icon = this.scaledResource(":/icons/ok.png");
   this.applyButton.setScaledFixedSize(24, 24);
   this.applyButton.toolTip = "Apply to Target View";
   this.applyButton.onClick = function() {
      dialog.doApply();
   };

   this.closeButton = new ToolButton(this);
   this.closeButton.icon = this.scaledResource(":/icons/cancel.png");
   this.closeButton.setScaledFixedSize(24, 24);
   this.closeButton.toolTip = "Close";
   this.closeButton.onClick = function() {
      // dialog.done() ends the dialog's event loop but — unlike the native
      // window-close button/Cmd+W — does not fire onClose() at all, so the
      // scratch-window cleanup there never ran. Call it explicitly first;
      // its steps (timer stop, closeWindowById checks) are all idempotent,
      // so no harm if onClose() also ends up firing through some other path.
      dialog.onClose();
      dialog.done(0);
   };

   // Opens doc/scripts/FlatVignettingTuner/FlatVignettingTuner.html (built
   // from FlatVignettingTuner.pidoc via PixInsight's Documentation
   // Compiler) — Dialog.browseScriptDocumentation(scriptId) looks it up by
   // the \script id from the .pidoc source, which must match this string
   // exactly. Right-aligned after the stretch, matching the convention in
   // several of PixInsight's own bundled scripts (NBColourMapper.js,
   // AperturePhotometry.js, CombineImages.js, etc.) of putting the
   // documentation button on the opposite side from New Instance/Apply/
   // Close. The return-value check + fallback MessageBox (rather than a
   // bare call) matches the pattern used by ViewIdReplace.js/MureDenoise.js
   // for scripts whose documentation is an optional, separately-installed
   // package — exactly the case here, since the compiled doc ships in its
   // own update-repository package, not bundled with the script itself.
   this.browseDocumentationButton = new ToolButton(this);
   this.browseDocumentationButton.icon = this.scaledResource(":/process-interface/browse-documentation.png");
   this.browseDocumentationButton.setScaledFixedSize(24, 24);
   this.browseDocumentationButton.toolTip = "Browse Documentation";
   this.browseDocumentationButton.onClick = function() {
      if (!Dialog.browseScriptDocumentation("FlatVignettingTuner")) {
         (new MessageBox(
            "<p>Documentation has not been installed.</p>",
            "Flat Vignetting Tuner", StdIcon_Warning, StdButton_Ok
         )).execute();
      }
   };

   this.topButtonsSizer = new HorizontalSizer;
   this.topButtonsSizer.spacing = 6;
   this.topButtonsSizer.add(this.updateButton);
   this.topButtonsSizer.add(this.resetButton);
   this.topButtonsSizer.addStretch();

   // Bottom bar: New Instance / Apply / Close, icon-only, left-aligned,
   // Browse Documentation right-aligned — mirrors the standard PixInsight
   // process-dialog convention.
   this.bottomButtonsSizer = new HorizontalSizer;
   this.bottomButtonsSizer.spacing = 6;
   this.bottomButtonsSizer.add(this.newInstanceButton);
   this.bottomButtonsSizer.add(this.applyButton);
   this.bottomButtonsSizer.add(this.closeButton);
   this.bottomButtonsSizer.addStretch();
   this.bottomButtonsSizer.add(this.browseDocumentationButton);

   // ── Preview panel (embedded, right-hand side) ──
   this.previewControl = new PreviewControl(this);

   // Draws a dashed circle over the live preview marking the mask's sigma
   // radius (where the blend is ~61% corrected / 39% original), so the
   // radius slider's effect is visible directly on the image instead of
   // only as a number. Called by PreviewControl's own onPaint AFTER its
   // pan/zoom transform is already applied (see PreviewControl.jsh), so
   // coordinates here are plain image-pixel space — the same space
   // buildRadialMaskExpression() computes cx/cy/radius in. Uses
   // previewControl.previewImage (set by SetPreview) rather than the
   // downsampled cache window directly, so the circle stays correct
   // whether a full RGB composite or a single extracted channel is
   // currently displayed — extractChannel() preserves width/height either
   // way. Purely cosmetic: draws nothing back into any actual image data.
   this.previewControl.onCustomPaint = function(g, x0, y0, x1, y1) {
      if (!dialog.maskCheck.checked)
         return;
      var img = dialog.previewControl.previewImage;
      if (!img)
         return;
      var cx = img.width / 2;
      var cy = img.height / 2;
      var halfDiagonal = Math.sqrt(cx * cx + cy * cy);
      var radius = dialog.radiusControl.value * halfDiagonal;
      g.pen = new Pen(0xffffff00, 0, PenStyle_Dash); // yellow dashed, cosmetic (zero-width) stroke
      g.drawEllipse(cx - radius, cy - radius, cx + radius, cy + radius);
   };

   // ── Layout: left column (controls) / divider / right column (preview) ──
   this.sizerL = new VerticalSizer;
   this.sizerL.margin = 8;
   this.sizerL.spacing = 6;
   this.sizerL.add(this.infoLabel);
   this.sizerL.addSpacing(4);
   this.sizerL.add(labeledRow(this.targetLabel, this.targetViewList));
   this.sizerL.add(labeledRow(this.lFlatLabel, this.lFlatViewList));
   this.sizerL.add(labeledRow(this.rFlatLabel, this.rFlatViewList));
   this.sizerL.add(labeledRow(this.gFlatLabel, this.gFlatViewList));
   this.sizerL.add(labeledRow(this.bFlatLabel, this.bFlatViewList));
   this.sizerL.add(this.autoDetectFlatsButton);
   this.sizerL.addSpacing(8);
   this.sizerL.add(this.lOffsetControl);
   this.sizerL.add(this.rOffsetControl);
   this.sizerL.add(this.gOffsetControl);
   this.sizerL.add(this.bOffsetControl);
   this.sizerL.addSpacing(8);
   this.sizerL.add(this.maskCheck);
   this.sizerL.add(this.radiusControl);
   this.sizerL.addSpacing(8);
   this.sizerL.add(this.liveUpdateCheck);
   this.sizerL.add(this.boostedCheck);
   this.sizerL.add(this.showOriginalCheck);
   this.sizerL.add(labeledRow(this.channelLabel, this.channelCombo));
   this.sizerL.addSpacing(8);
   this.sizerL.add(this.topButtonsSizer);
   this.sizerL.addSpacing(4);
   this.sizerL.add(this.bottomButtonsSizer);
   this.sizerL.addStretch();

   this.sizerR = new VerticalSizer;
   this.sizerR.margin = 8;
   this.sizerR.add(this.previewControl, 100);

   this.leftPanel = new Control(this);
   this.leftPanel.sizer = this.sizerL;
   this.leftPanel.setFixedWidth(360);

   this.centrePanel = new Control(this);
   this.centrePanel.setFixedWidth(2);
   this.centrePanel.backgroundColor = 0xffc0c0c0;

   this.rightPanel = new Control(this);
   this.rightPanel.sizer = this.sizerR;

   this.sizer = new HorizontalSizer;
   this.sizer.add(this.leftPanel);
   this.sizer.add(this.centrePanel);
   this.sizer.add(this.rightPanel, 100);

   this.autoDetectFlats();
   this.updateChannelModeUI();

   // ── New Instance parameter persistence ──
   // Only the numeric offsets and checkbox states round-trip through a
   // dragged "New Instance" icon — the target/flat view selections are
   // session-specific and wouldn't mean anything reloaded into a future
   // session, so those are deliberately left out and always picked fresh
   // (or auto-detected, above). Loaded here — before the preview timer
   // captures its initial state key below — so a reopened instance starts
   // from the saved values rather than the hardcoded defaults.
   this.loadParameters = function() {
      if (!Parameters.isViewTarget && !Parameters.isGlobalTarget)
         return;
      if (Parameters.has("rOffset"))
         dialog.rOffsetControl.setValue(Parameters.getReal("rOffset"));
      if (Parameters.has("gOffset"))
         dialog.gOffsetControl.setValue(Parameters.getReal("gOffset"));
      if (Parameters.has("bOffset"))
         dialog.bOffsetControl.setValue(Parameters.getReal("bOffset"));
      if (Parameters.has("lOffset"))
         dialog.lOffsetControl.setValue(Parameters.getReal("lOffset"));
      if (Parameters.has("maskEnabled"))
         dialog.maskCheck.checked = Parameters.getBoolean("maskEnabled");
      if (Parameters.has("maskRadius"))
         dialog.radiusControl.setValue(Parameters.getReal("maskRadius"));
      dialog.radiusControl.enabled = dialog.maskCheck.checked;
      if (Parameters.has("boosted"))
         dialog.boostedCheck.checked = Parameters.getBoolean("boosted");
      if (Parameters.has("liveUpdate"))
         dialog.liveUpdateCheck.checked = Parameters.getBoolean("liveUpdate");
      if (Parameters.has("showOriginal"))
         dialog.showOriginalCheck.checked = Parameters.getBoolean("showOriginal");
      if (Parameters.has("previewChannel"))
         dialog.channelCombo.currentItem = Parameters.getInteger("previewChannel");
   };

   this.exportParameters = function() {
      Parameters.set("rOffset", dialog.rOffsetControl.value);
      Parameters.set("gOffset", dialog.gOffsetControl.value);
      Parameters.set("bOffset", dialog.bOffsetControl.value);
      Parameters.set("lOffset", dialog.lOffsetControl.value);
      Parameters.set("maskEnabled", dialog.maskCheck.checked);
      Parameters.set("maskRadius", dialog.radiusControl.value);
      Parameters.set("boosted", dialog.boostedCheck.checked);
      Parameters.set("liveUpdate", dialog.liveUpdateCheck.checked);
      Parameters.set("showOriginal", dialog.showOriginalCheck.checked);
      Parameters.set("previewChannel", dialog.channelCombo.currentItem);
   };

   dialog.loadParameters();

   // ── Live-update debounce ──
   // A periodic Timer polls this key at a fixed interval and only recomputes
   // when it has actually changed since the last tick — this coalesces
   // rapid slider drag ticks (NumericControl fires onValueUpdated on every
   // step, as fine as 0.01) into at most one recompute per interval, using
   // whatever the latest value is at that point. Pattern taken from
   // PixInsight's own bundled CombineHaToRGB.js (previewTimer).
   this.getUIStateKey = function() {
      var targetView = dialog.targetViewList.currentView;
      var rFlat = dialog.rFlatViewList.currentView;
      var gFlat = dialog.gFlatViewList.currentView;
      var bFlat = dialog.bFlatViewList.currentView;
      var lFlat = dialog.lFlatViewList.currentView;
      return (isValidView(targetView) ? targetView.id : "") + "|" +
             (isValidView(rFlat) ? rFlat.id : "") + "|" +
             (isValidView(gFlat) ? gFlat.id : "") + "|" +
             (isValidView(bFlat) ? bFlat.id : "") + "|" +
             (isValidView(lFlat) ? lFlat.id : "") + "|" +
             dialog.rOffsetControl.value.toFixed(6) + "|" +
             dialog.gOffsetControl.value.toFixed(6) + "|" +
             dialog.bOffsetControl.value.toFixed(6) + "|" +
             dialog.lOffsetControl.value.toFixed(6) + "|" +
             (dialog.maskCheck.checked ? "1" : "0") + "|" +
             dialog.radiusControl.value.toFixed(6) + "|" +
             (dialog.boostedCheck.checked ? "1" : "0") + "|" +
             (dialog.showOriginalCheck.checked ? "1" : "0") + "|" +
             dialog.channelCombo.currentItem;
   };

   this.previewTimer = new Timer();
   this.previewTimer.interval = 0.5; // seconds — matches CombineHaToRGB.js's proven value
   this.previewTimer.periodic = true;
   this.previewTimer.lastKey = dialog.getUIStateKey();
   this.previewTimer.onTimeout = function() {
      if (!dialog.liveUpdateCheck.checked)
         return;
      var key = dialog.getUIStateKey();
      if (key == this.lastKey)
         return;
      // updatePreview() itself guards against overlapping with another
      // in-flight call (from a checkbox/button, or this same timer) and
      // reports whether it actually ran. Only advance lastKey if it did —
      // otherwise this key never got processed and we must retry next tick.
      // Silent: an automatic tick must never pop an error dialog — e.g. if
      // nothing is selected yet, this would otherwise fire every 0.5s
      // forever with no way to dismiss it.
      if (dialog.updatePreview(true))
         this.lastKey = key;
   };
   this.previewTimer.start();

   // ── Validation ──
   // checkSelections() is the silent version — no dialogs — used by
   // automatic/live paths (the timer, the boosted-stretch checkbox) so a
   // not-yet-fully-configured dialog doesn't spam modal error boxes on a
   // timer forever. validateSelections() wraps it with an error dialog, for
   // explicit user actions (Update Preview / Apply buttons) where feedback
   // on what's missing is actually wanted.
   this.checkSelections = function() {
      var targetView = dialog.targetViewList.currentView;
      if (!isValidView(targetView))
         return "Select a target view.";

      var flats = targetView.image.isColor
         ? [
              ["R", dialog.rFlatViewList.currentView],
              ["G", dialog.gFlatViewList.currentView],
              ["B", dialog.bFlatViewList.currentView]
           ]
         : [
              ["L", dialog.lFlatViewList.currentView]
           ];

      for (var i = 0; i < flats.length; ++i) {
         var label = flats[i][0];
         var flatView = flats[i][1];
         if (!isValidView(flatView))
            return "Select the " + label + " flat.";
         if (flatView.image.isColor)
            return "The " + label + " flat must be a mono image.";
         if (flatView.image.width != targetView.image.width ||
             flatView.image.height != targetView.image.height)
            return "The " + label + " flat (" + flatView.image.width + "x" +
               flatView.image.height + ") doesn't match the target view's " +
               "dimensions (" + targetView.image.width + "x" + targetView.image.height + ").";
      }
      return null; // no problem
   };

   this.validateSelections = function() {
      var problem = dialog.checkSelections();
      if (problem) {
         errorBox(problem);
         return false;
      }
      return true;
   };

   // ── Preview cache ──
   // Rebuilds the downsampled target/flat copies only when the actual
   // selected source views change, not on every call (cheap to call on
   // every tick). _cacheGeneration bumps on every actual rebuild — used
   // below to detect "the pixel content underneath changed" even when the
   // view IDs (and so the id-based key) stayed the same, e.g. after Apply
   // modifies the real target view in place without changing its id.
   // Only the flats relevant to the current target view's color-ness get
   // downsampled — a flat picker for the inactive mode may have nothing
   // selected at all (e.g. the L flat while a color view is active), so
   // each is skipped if null rather than assumed present.
   this._cacheKey = null;
   this._cacheGeneration = 0;
   this.ensurePreviewCache = function() {
      var targetView = dialog.targetViewList.currentView;
      var rFlat = dialog.rFlatViewList.currentView;
      var gFlat = dialog.gFlatViewList.currentView;
      var bFlat = dialog.bFlatViewList.currentView;
      var lFlat = dialog.lFlatViewList.currentView;
      var key = targetView.id + "|" +
         (isValidView(rFlat) ? rFlat.id : "") + "|" +
         (isValidView(gFlat) ? gFlat.id : "") + "|" +
         (isValidView(bFlat) ? bFlat.id : "") + "|" +
         (isValidView(lFlat) ? lFlat.id : "");

      if (dialog._cacheKey == key && !ImageWindow.windowById(CACHE_TARGET_ID).isNull)
         return;

      downsampleView(targetView, PREVIEW_MAX_DIM, CACHE_TARGET_ID);
      if (isValidView(rFlat)) downsampleView(rFlat, PREVIEW_MAX_DIM, CACHE_RFLAT_ID);
      if (isValidView(gFlat)) downsampleView(gFlat, PREVIEW_MAX_DIM, CACHE_GFLAT_ID);
      if (isValidView(bFlat)) downsampleView(bFlat, PREVIEW_MAX_DIM, CACHE_BFLAT_ID);
      if (isValidView(lFlat)) downsampleView(lFlat, PREVIEW_MAX_DIM, CACHE_LFLAT_ID);
      dialog._cacheKey = key;
      dialog._cacheGeneration++;
   };

   // ── Preview ──
   // _updating guards against overlapping calls: the timer, the offset
   // sliders' checkbox, and the buttons can all reach updatePreview(), and
   // PixInsight appears to pump its event loop during the long native
   // PixelMath/HistogramTransformation calls below — without this guard, a
   // click during an in-flight update can re-enter this function and run
   // two of those multithreaded processes concurrently against the same
   // scratch window, which crashed PixInsight outright (SIGSEGV inside its
   // HistogramTransformation engine). Returns true if it actually ran, so
   // the timer knows whether to advance its own "last handled" key.
   //
   // `silent`: true for automatic/live callers (the timer, the boosted-
   // stretch checkbox) — just quietly does nothing if not fully configured
   // yet, rather than popping an error dialog. false/omitted for explicit
   // user actions (Update Preview / Reset Offsets buttons) where showing
   // what's missing is actually useful.
   // The "corrected" and "original" stretched previews are cached
   // independently — each keyed on exactly what affects it — so toggling
   // "Show original" just swaps between two already-computed windows
   // instead of rerunning PixelMath/HistogramTransformation. Both keys
   // start with _cacheGeneration (not the id-based _cacheKey string) so
   // that Apply — which changes the real target view's pixel content without
   // changing its id — still correctly invalidates both.
   // _closing guards against a specific race: PixInsight appears to pump
   // its Qt event loop during the long native PixelMath/HistogramTransformation
   // calls below (see point 14 in memory — this is the same mechanism that
   // caused the earlier crash), so a Close click (icon or the native red
   // window button) can run onClose()'s cleanup *while* this function is
   // still in flight, and then execution resumes here afterward — past
   // that cleanup — and can recreate a scratch window that never gets
   // closed again. The check at the top stops a *new* call from starting
   // once closing has begun; the check in the `finally` block catches an
   // already-in-flight call that resumed and recreated windows after
   // onClose's first cleanup pass already ran.
   this._updating = false;
   this._closing = false;
   this._correctedKey = null;
   this._originalKey = null;
   this._channelKeys = {}; // channelWindowId(...) -> base key it was extracted from
   this.updatePreview = function(silent) {
      if (dialog._updating || dialog._closing)
         return false;
      if (silent) {
         if (dialog.checkSelections() != null)
            return false;
      } else {
         if (!dialog.validateSelections())
            return false;
      }

      dialog._updating = true;
      try {
         dialog.ensurePreviewCache();
         var cacheTargetView = ImageWindow.windowById(CACHE_TARGET_ID).mainView;
         var isColor = cacheTargetView.image.isColor;
         var boosted = dialog.boostedCheck.checked;
         var clip = boosted ? BOOSTED_SHADOWS_CLIP : NORMAL_SHADOWS_CLIP;
         var bkg = boosted ? BOOSTED_TARGET_BKG : NORMAL_TARGET_BKG;

         var resultWindow;
         if (dialog.showOriginalCheck.checked) {
            var originalKey = dialog._cacheGeneration + "|" + (boosted ? "1" : "0");
            resultWindow = ImageWindow.windowById(PREVIEW_ORIGINAL_ID);
            if (dialog._originalKey != originalKey || resultWindow.isNull) {
               resultWindow = resetScratchWindow(cacheTargetView.image, PREVIEW_ORIGINAL_ID);
               bakeStretch(resultWindow.mainView, clip, bkg);
               dialog._originalKey = originalKey;
            }
         } else {
            var maskEnabled = dialog.maskCheck.checked;
            var correctedKey = dialog._cacheGeneration + "|" +
               (isColor
                  ? dialog.rOffsetControl.value.toFixed(6) + "|" +
                    dialog.gOffsetControl.value.toFixed(6) + "|" +
                    dialog.bOffsetControl.value.toFixed(6)
                  : dialog.lOffsetControl.value.toFixed(6)) + "|" +
               (maskEnabled ? "1|" + dialog.radiusControl.value.toFixed(6) : "0") + "|" +
               (boosted ? "1" : "0");
            resultWindow = ImageWindow.windowById(PREVIEW_ID);
            if (dialog._correctedKey != correctedKey || resultWindow.isNull) {
               resultWindow = resetScratchWindow(cacheTargetView.image, PREVIEW_ID);
               // Built from the CACHE_TARGET_ID window's own dimensions
               // (the downsampled preview copy), not the real target view's
               // — the mask's centre/radius must be baked relative to
               // whatever image PixelMath is actually about to run on.
               setRadialMask(
                  resultWindow, maskEnabled,
                  cacheTargetView.image.width, cacheTargetView.image.height,
                  dialog.radiusControl.value, CACHE_MASK_ID
               );
               if (isColor) {
                  runPixelMathRGB(
                     resultWindow.mainView,
                     CACHE_RFLAT_ID,
                     CACHE_GFLAT_ID,
                     CACHE_BFLAT_ID,
                     dialog.rOffsetControl.value,
                     dialog.gOffsetControl.value,
                     dialog.bOffsetControl.value
                  );
               } else {
                  runPixelMathMono(
                     resultWindow.mainView,
                     CACHE_LFLAT_ID,
                     dialog.lOffsetControl.value
                  );
               }
               // Mask must be off before the stretch below — HistogramTransformation
               // is a process too, and would otherwise blend the stretch itself
               // toward the edges instead of applying it uniformly.
               resultWindow.maskEnabled = false;
               bakeStretch(resultWindow.mainView, clip, bkg);
               dialog._correctedKey = correctedKey;
            }
         }

         // Pixel data is already stretched, so no view/color-transformation
         // is needed here — SetPreview just renders it as-is. Both scratch
         // windows are deliberately left open for reuse; only closed when
         // the dialog itself closes.
         var displayImage = resultWindow.mainView.image;
         var channelIndex = dialog.channelCombo.currentItem; // 0=RGB, 1=R, 2=G, 3=B
         if (isColor && channelIndex > 0) {
            // Cached per (corrected/original x R/G/B) combination, keyed on
            // the base result's own key — so re-visiting a combination
            // already seen since that base last changed is instant, not
            // re-extracted every time.
            var stateTag = dialog.showOriginalCheck.checked ? "original" : "corrected";
            var baseKey = dialog.showOriginalCheck.checked ? originalKey : correctedKey;
            var winId = channelWindowId(stateTag, channelIndex);
            var channelWindow = ImageWindow.windowById(winId);
            if (dialog._channelKeys[winId] != baseKey || channelWindow.isNull) {
               channelWindow = extractChannel(resultWindow.mainView, channelIndex - 1, winId);
               dialog._channelKeys[winId] = baseKey;
            }
            displayImage = channelWindow.mainView.image;
         }
         dialog.previewControl.SetPreview(displayImage, null, null);
      } finally {
         dialog._updating = false;
         // Catch-up sweep: if the dialog started closing while this call
         // was still in flight (see the comment above _closing), any
         // scratch window recreated above after onClose()'s own cleanup
         // already ran would otherwise be orphaned. Clean up again now
         // that this call is actually done.
         if (dialog._closing) {
            closePreviewWindow();
            closeCacheWindows();
         }
      }
      return true;
   };

   // ── Apply ──
   this.doApply = function() {
      if (dialog._updating) {
         errorBox("A preview update is still in progress — try again in a moment.");
         return;
      }
      if (!dialog.validateSelections())
         return;

      var targetView = dialog.targetViewList.currentView;
      var isColor = targetView.image.isColor;
      var msg = "Apply the current offsets permanently to '" + targetView.id + "'?\n" +
                "This runs as a normal process on that view, so Ctrl+Z will undo it.";
      if ((new MessageBox(msg, "Flat Vignetting Tuner", StdIcon_Question,
             StdButton_Yes, StdButton_Cancel)).execute() != StdButton_Yes)
         return;

      dialog._updating = true;
      try {
         // Built from the real target view's own (full-resolution)
         // dimensions — different from whatever the preview cache used —
         // so the mask's centre/radius line up with the actual image
         // PixelMath is about to modify in place. targetView.window (not
         // targetView itself) is what carries .mask/.maskEnabled.
         setRadialMask(
            targetView.window, dialog.maskCheck.checked,
            targetView.image.width, targetView.image.height,
            dialog.radiusControl.value, APPLY_MASK_ID
         );
         if (isColor) {
            runPixelMathRGB(
               targetView,
               dialog.rFlatViewList.currentView.id,
               dialog.gFlatViewList.currentView.id,
               dialog.bFlatViewList.currentView.id,
               dialog.rOffsetControl.value,
               dialog.gOffsetControl.value,
               dialog.bOffsetControl.value
            );
         } else {
            runPixelMathMono(
               targetView,
               dialog.lFlatViewList.currentView.id,
               dialog.lOffsetControl.value
            );
         }
         // Don't leave a mask attached to the user's real view after we're
         // done with it — this tool's masking is an internal implementation
         // detail of the Apply step, not something that should linger as a
         // side effect on their view afterward.
         targetView.window.maskEnabled = false;
      } finally {
         dialog._updating = false;
      }

      // The view now embeds these offsets, so 0 is the new "no further change".
      dialog.rOffsetControl.setValue(0);
      dialog.gOffsetControl.setValue(0);
      dialog.bOffsetControl.setValue(0);
      dialog.lOffsetControl.setValue(0);
      // The real target view's pixel data just changed, so the cached
      // downsampled preview copy of it is now stale — force a rebuild.
      dialog._cacheKey = null;
      dialog.updatePreview(true); // silent — selections were just validated above
   };

   this.onClose = function() {
      // Set first, before any cleanup: stops updatePreview() from starting
      // fresh, and — since this cleanup pass can run while an update is
      // still mid-flight (see the comment on _closing above) — that call's
      // own finally block will run a catch-up cleanup once it actually
      // finishes, rather than leaving anything it recreates in the meantime
      // orphaned.
      dialog._closing = true;
      dialog.previewTimer.stop();
      closePreviewWindow();
      closeCacheWindows();
      // onClose is documented as returning Boolean — must return true to
      // let the close actually proceed. Without this, the native window
      // close button (and Cmd+W) was likely being silently vetoed, since
      // the previous version returned undefined (falsy).
      return true;
   };
} // constructor
} // class FlatVignettingTunerDialog

function main() {
   var dialog = new FlatVignettingTunerDialog();
   dialog.execute();
}

main();
