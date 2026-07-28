# PJSR Development Notes

Notes collected while building [FlatVignettingTuner](README.md) against
PixInsight's newer V8-based JavaScript runtime (1.9.4 "Lockhart" and
later). Most existing documentation, forum examples, and bundled-script
templates still target the legacy SpiderMonkey ('sm') engine, so a fair
amount of this had to be reverse-engineered against PixInsight's own
bundled scripts (`src/scripts/` in the install tree) rather than found
written down anywhere. Sharing it here in case it saves someone else the
same debugging.

Where something is confirmed by a live test, that's noted explicitly;
otherwise treat it as "applied from strong evidence, not independently
re-verified."

## Contents

- [The V8 engine](#the-v8-engine)
- [PixelMath](#pixelmath)
- [Window masking (any process)](#window-masking-any-process)
- [Live preview & UI patterns](#live-preview--ui-patterns)
- [Documentation (PIDoc) & distribution](#documentation-pidoc--distribution)

## The V8 engine

**Select the engine explicitly**, or scripts fail with `Error: The legacy
'sm' JavaScript engine is not available in this PixInsight build.` Put
`#engine v8` as the literal first line of the file, before even
`#feature-id` or comments.

`#engine` actually has five selectors, not just `v8` vs `sm`:

- `#engine v8` (= `v8-new`, the default meaning of plain `v8`): a fresh,
  isolated V8 runtime is created for this run and destroyed when the
  script terminates. Negligible overhead (~20-30ms), no cross-run
  pollution — the right default for almost everything.
- `v8-default`: runs on the persistent "root" engine (the one the `v8`
  command in the Process Console talks to). Side effects leak and
  accumulate for the whole PixInsight session. Fine for interactive
  testing, not for shipped scripts.
- `v8-private`: a new runtime is created on first run but kept alive and
  reused on every subsequent run of the same script file.
- `sm`: the legacy SpiderMonkey engine — the default when no `#engine`
  line is present at all, which is why old/unmigrated scripts still
  "work" until run on a build without `sm` (e.g. macOS ARM64), where they
  fail outright.

Follow `#engine`/`#feature-*` immediately with
`CoreApplication.ensureMinimumVersion(1, 9, 4);` — the official guard
against running on an incompatible version.

**Core widget classes are now native — don't include their `.jsh`
shims.** `#include <pjsr/Sizer.jsh>` (and anything that transitively
includes it, e.g. `NumericControl.jsh`) throws `SyntaxError: Identifier
'HorizontalSizer' has already been declared`. `Dialog`, `Label`,
`PushButton`, `CheckBox`, `ViewList`, `MessageBox`, `HorizontalSizer`,
`VerticalSizer`, `NumericControl`, `Slider`, etc. are built into the
engine now; the old `.jsh` files tried to (re)define them in pure JS,
which now collides. Just use the classes directly, no include.

Headers that are pure `#define NAME value` macros are still safe and
still needed (`FrameStyle.jsh`, `StdButton.jsh`, `StdIcon.jsh`,
`TextAlign.jsh`, `PenStyle.jsh`, `ColorSpace.jsh`, etc.) — preprocessor
text substitution, nothing to collide with.

**Custom `Dialog` subclasses need real ES6 `class` syntax.** The classic
`function MyDialog(){ this.__base__ = Dialog; this.__base__(); ... }
MyDialog.prototype = new Dialog;` idiom throws `TypeError: The 'Dialog'
class constructor cannot be invoked without 'new'`. Use:
```js
class MyDialog extends Dialog {
   constructor() {
      super();
      // ...
   }
}
```
Drop `.prototype = new Dialog` entirely — `extends` handles it.

One nuance: a `class ... extends CoreClass` should be a `class`
**expression**, not a **declaration**, for any script that might run
under `v8-private`/`v8-default` — under those modes the same runtime can
execute a script's top-level code more than once, and a class
*declaration* can't be redeclared in the same scope. `var FooDialog =
class extends Dialog { ... };` works fine under `v8-new` too and costs
nothing, so it's a safe default even if the script currently only runs
under `v8-new`.

**Modern enum/constant style uses dot-notation namespace objects, not
flat macros** — e.g. `StdIcon.Error`, `StdButton.Ok`,
`StdCursor.OpenHand`, `MouseButton.Left`, `KeyModifier.Shift`. These are
native globals now, no `#include` needed at all. The old `#define`-based
flat constants (`StdIcon_Error` via `#include <pjsr/StdIcon.jsh>`) still
work too (pure macros), but dot-notation is what actively-maintained
scripts use. Several old macro families were also renamed to a
differently-named class, not just dotted:

| Old macro prefix | New class |
|---|---|
| `Cipher_*` | `CipherAlgorithm.*` |
| `Compression_*` | `CompressionAlgorithm.*` |
| `FileType_*`, `FileAttribute_*`, `FilePermission_*` | `FileFlag.*` |
| `GradientSpread_*` | `GradientSpreadMode.*` |
| `Interpolation_*` | `InterpolationAlgorithm.*` |
| `Key_*` | `KeyCode.*` |
| `MorphOp_*` | `MorphologicalOp.*` |
| `RBFType_*` | `RadialBasisFunction.*` |
| `ReadTextOptions_*` | `ReadTextOption.*` |
| `SampleType_*` | `PixelSampleType.*` |
| `TextAlign_*` | `TextAlignment.*` |

**Invalid results are now plain `null` in most APIs** — `View.viewById()`,
`View.image`, `View.window`, `ImageWindow.previewById()` all return
`null` for an invalid lookup. **`ViewList.currentView` is a different
case**: it returns a real, non-null "null view" object (`.isNull ===
true`) rather than JS `null` when nothing is selected — a plain
truthiness check (`if (view)`) silently passes and can crash downstream.
A helper that covers both shapes:
```js
function isValidView(v) {
   return v != null && !v.isNull;
}
```
Use it (or the equivalent) everywhere a view/lookup result needs
validating, regardless of which invalid-result shape the specific API
actually returns.

**Deprecated: `gc()` and most of `Global.*`.** `gc()` is a no-op now;
call explicit `.free()`/`.clear()` on large objects (`Image`, `Bitmap`,
`ByteArray`) instead of relying on GC timing. Only `cerr()`, `cerrln()`,
`cflush()`, `cout()`, `coutln()`, and `format()` survive from the old
global helpers — the rest moved to `CoreApplication`, `Runtime`, `File`,
`System`. `ImageStatistics` is removed entirely; use `Image.median()`,
`.MAD()`, `.stdDev()`, `.rangeClippingEnabled`, etc. directly.

**New classes worth knowing about**: `FMath` (WASM-accelerated drop-in
`Math` replacement, notably faster for heavy calculation loops); `Stat`
(replaces the deprecated statistical extensions PJSR used to bolt onto
`Math`); `ImageIterator` (near-native-speed direct pixel access via a
typed array over the image's real memory — `new ImageIterator(image,
channel)`, indexed as `iterator[y][x]`, `.toReal()`/`.toSample()` to
convert to/from the image's native integer range — the replacement for
the removed `Image.forEachPixel()`/`forEachSample()` family). No JS
worker threads yet, so `ImageIterator` loops are currently
single-threaded.

**No real conflict between preprocessor directives and ES2022 private
class fields (`#foo`).** PJSR's preprocessor ignores any `#`-line that
isn't one of its own recognized directives (`#define #else #endif
#engine #error #feature-icon #feature-id #feature-info #if #ifdef #ifeq
#ifgt #ifgteq #iflt #iflteq #ifndef #ifneq #ifnoneof #ifoneof #include
#script-id #undef #warning`), so `class Foo { #bar = 42; ... }` inside a
script works fine — just don't name a private field identically to one
of those directive keywords.

## PixelMath

**Per-channel expression mapping is off by one from the intuitive
guess.** With `useSingleExpression = false`: `P.expression` (not
`expression1`!) drives channel 0 (R), `P.expression1` drives channel 1
(G), `P.expression2` drives channel 2 (B). `P.expression3` is for a
4th/alpha channel — silently does nothing on a plain RGB image if your
B-channel logic ends up there.

**`PixelMath.SameAsTarget`/`.RGB`/`.Gray` are static properties directly
on the class, not `.prototype.*`** — `PixelMath.prototype.SameAsTarget`
throws `Invalid argument type: signed integer value expected` under the
new engine.

**`x()`/`y()` return the current pixel's raw pixel coordinates (0-based),
not normalized `[0,1]` values.** Called bare, no arguments, inside an
expression string — confirmed against real usage in Pleiades Astrophoto's
own bundled scripts comparing `x()`/`y()` directly against literal pixel
margins and crop-rectangle bounds. (Uppercase `X()`/`Y()` normalized
variants, or `w()`/`h()` size functions, weren't found in use anywhere —
don't assume they exist without separately confirming.) To use image
dimensions/geometry in an expression, compute them as plain JS numbers
and interpolate as literals into the expression string, e.g.:
```js
"exp(-((x()-" + cx + ")*(x()-" + cx + ")+(y()-" + cy + ")*(y()-" + cy + "))/" + twoSigma2 + ")"
```

## Window masking (any process)

PixInsight's masking is a **window property**, not a per-process
parameter — you don't pass a mask into `PixelMath` or any other process
instance. Instead:
```js
imageWindow.mask = maskWindow;      // an ImageWindow, not a View or Image
imageWindow.maskInverted = false;
imageWindow.maskEnabled = true;

someProcess.executeOn(imageWindow.mainView);

imageWindow.maskEnabled = false;    // disable again once done
```
`mask`/`maskEnabled`/`maskInverted`/`maskVisible`/`maskMode` all live on
`ImageWindow`, **not** `View` — if you're starting from a `View`, use
`view.window.mask`. (Some bundled scripts name an `ImageWindow` variable
`...View`, e.g. one uses `data.targetView.mask` where `data.targetView`
is actually an `ImageWindow` — don't infer the type from a variable's
name.)

Semantics: PixInsight's core blends `new_pixel = mask*processed +
(1-mask)*original` for *any* process run against a masked,
mask-enabled window — a genuine weighted average of old and new pixel
values, not something each process implements itself. `maskVisible` and
`maskMode` are display-only (how the mask is shown as an overlay while
editing) and don't affect this blend.

If you want this behavior (e.g. "apply a correction at full strength in
the centre, tapering toward the edges"), use the real window-masking
mechanism rather than hand-rolling something similar inside your own
expression math — multiplying a falloff factor into a correction term
*before* a division, for example, is not the same as linearly blending
the fully-corrected and original pixel values, and produces visibly
different (worse) results at the edges.

Masking must be disabled again before running any *other* process that
should apply uniformly (e.g. a preview stretch) — otherwise that process
gets blended toward the edges too.

## Live preview & UI patterns

**To embed a live, pannable/zoomable image preview directly inside a
`Dialog`** (instead of a separate floating `ImageWindow`), PixInsight
ships a reusable `PreviewControl extends Frame` class
(`Toolbox/PixInsightToolsPreviewControl.jsh` in the install tree, used
as-is by several bundled scripts). Copy it into your project and
`#include "PreviewControl.jsh"` (quoted/relative include, resolved
against the including script's own directory):
```js
this.previewControl = new PreviewControl(this);   // add to a sizer as normal
this.previewControl.SetPreview(image, view, metadata);
```
`SetPreview` renders `image` via `image.render()` and, if `view` is
given, bakes that view's *current* screen transfer function into the
bitmap via `view.window.applyColorTransformation(bmp)`. Has a built-in
zoom in/out/fit toolbar, mouse pan, and shift-drag zoom-rect. A copy is
included in this repo as [`PreviewControl.jsh`](PreviewControl.jsh).

For custom overlay drawing on top of the preview, set
`previewControl.onCustomPaint = function(g, x0, y0, x1, y1) { ... }` — it
runs *after* the control's own pan/zoom transform is applied, so drawing
coordinates are plain image-pixel space, not screen space.
`Graphics.drawEllipse(x0, y0, x1, y1)` takes a bounding box (two opposite
corners), the same convention as `drawRect` — not centre+radius or
x/y/width/height. `new Pen(color, width, style)` with `width = 0` is the
standard Qt "cosmetic pen" convention (always exactly 1 device pixel
regardless of any active scale transform) — worth using specifically
inside a zoomable preview's paint hook, where a fixed non-zero width
would otherwise scale along with the image.

**`view.window.applyColorTransformation(bmp)` does not apply a
screen-only STF to a rendered bitmap** — it's for ICC/color-space
management, not stretching. A screen-only `ScreenTransferFunction` +
`applyColorTransformation` produces no visible stretch on a rendered
preview bitmap (stays linear/near-black), even though that exact call
pattern appears in some bundled scripts (their "instant" redraw path
doesn't re-stretch live at all — it redraws an *already-stretched*
cached bitmap). To actually bake a stretch into a rendered preview, apply
a real `HistogramTransformation` to a disposable scratch copy — never
the real target view:
```js
var median = view.computeOrFetchProperty("Median");
var mad = view.computeOrFetchProperty("MAD");
mad.mul(1.4826); // coherent with a normal distribution

// per channel c:
//   c0 = Math.range(median.at(c) + shadowsClipping * mad.at(c), 0, 1);
//   m  = Math.mtf(targetBackground, median.at(c) - c0);

var H = new HistogramTransformation;
H.H = A; // [R, G, B, RGB/K, alpha], tuple order [c0, m, c1, r0, r1] per channel
H.executeOn(view);
```
Note the tuple order — `[c0, m, c1, r0, r1]` — differs from
`ScreenTransferFunction.STF`'s `[c0, c1, m, r0, r1]`. `Math.mtf(m, x)`
and `Math.range(x, lo, hi)` are built-in, no need to hand-roll either.

**`HistogramTransformation.H` is `[R, G, B, RGB/K, alpha]` — for a mono
image, the channel is only read from index 3 (RGB/K), not index 0.**
Writing a computed stretch curve into `H[0]` "as if" it were the single
channel is silently ignored on a genuinely mono/single-channel target —
the process runs with no error, but the image stays unstretched:
```js
A[isColor ? channelIndex : 3] = [c0, m, c1, r0, r1];
```
For an *unlinked* per-channel stretch on a color image, indices 0/1/2
are correct — it's specifically the mono case that needs index 3.

**PixelMath (and any other full-image process) cost scales with pixel
count and dwarfs the stretch cost** — for a responsive *live* preview
(e.g. a slider being dragged), pixel count is the lever that matters.
Pattern: downsample the working images once via `Resample`, cache the
downsampled scratch copies keyed on the selected source view IDs, and
only ever run the real operation at full resolution for the final
commit/apply step.
```js
var R = new Resample;
R.absoluteMode = Resample.ForceWidthAndHeight;
R.mode = Resample.AbsolutePixels;
R.interpolation = Resample.BicubicSpline;
R.xSize = targetWidth;
R.ySize = targetHeight;
R.executeOn(view, false);
```

**`NumericControl.onValueUpdated` fires on every drag tick, not just on
release** — as fine-grained as the control's own step. Don't hook it for
anything expensive; instead use a periodic `Timer` (native global, no
include needed) that polls a cheap "state key" string (concatenation of
all relevant view IDs + control values) at a fixed interval and only
recomputes when the key has actually changed since the last tick:
```js
this.previewTimer = new Timer();
this.previewTimer.interval = 0.5; // seconds
this.previewTimer.periodic = true;
this.previewTimer.lastKey = dialog.getUIStateKey();
this.previewTimer.onTimeout = function() {
   var key = dialog.getUIStateKey();
   if (key == this.lastKey) return;
   if (dialog.updatePreview(true)) // returns whether it actually ran
      this.lastKey = key;
};
this.previewTimer.start();
```

**Any control handler that can call an expensive/multithreaded PJSR
process must share one mutual-exclusion guard with every other caller
that can reach it** — a per-caller guard (e.g. only on the Timer) is not
enough. PixInsight appears to pump its Qt event loop during long native
calls (`PixelMath`, `HistogramTransformation`, etc.), which is enough
for a checkbox click's JS handler to genuinely interleave with an
in-flight call from elsewhere and run two multithreaded processes
concurrently against the same scratch window — this produced a hard
crash (`SIGSEGV` inside PixInsight's own histogram-transformation
engine, not a catchable script error) when only the timer had a busy
guard and a checkbox's `onCheck` handler didn't. Fix: a single boolean
flag checked/set *inside* the shared expensive function itself, not
inside any individual caller — so every caller (timer, checkboxes,
buttons) is covered by the same lock. Have the guarded function return
whether it actually ran, so a polling timer knows whether to advance its
own "last handled" key or retry next tick.

**A silently-failing automatic path must not show modal error dialogs**
— or a `Timer` retrying it every tick will spam them indefinitely with
no clean way to dismiss. Split validation into a silent checker
returning a message-or-`null` (no UI) and a thin wrapper that shows a
dialog; give the shared expensive function a `silent` parameter so
automatic callers (timer, checkbox `onCheck`) use the silent checker and
just no-op if not ready, while explicit user actions (button clicks) use
the dialog-showing version.

**`Dialog.done(n)` does not fire `onClose()`** — only the native
window-close button (and Cmd+W) does. If cleanup logic lives in
`onClose()`, any custom in-dialog "Close"/"Cancel" button must call
`dialog.onClose()` explicitly before `dialog.done(n)` (make the
`onClose()` body idempotent so it's safe if the framework also invokes
it again through some other path). More generally, don't assume every
way of ending a `Dialog` funnels through the same handler.

Relatedly: a cleanup handler that runs while an expensive call is still
in-flight can be raced by that call resuming afterward, since the event
loop gets pumped during long native calls (see above) — a close request
can run `onClose()`'s cleanup *while* an update function is still
executing further up the call stack, and that resumed call can recreate
a scratch window *after* cleanup already ran, orphaning it. Fix pattern:
a `_closing` flag set first thing in `onClose()` (before any cleanup) so
no *new* call can start, plus a second catch-up cleanup pass inside the
expensive function's own `finally` block, gated on that same flag.

## Documentation (PIDoc) & distribution

### PIDoc source

PIDoc is PixInsight's own LaTeX-like markup for reference documentation,
compiled by the bundled Documentation Compiler script
(`Script > Utilities > Documentation Compiler`) into the HTML pages under
`doc/scripts/`, `doc/tools/`, etc. Skeleton for a script doc:
```
\documentclass PIScriptDoc

\script MyScriptName

\brief { A short sentence. }
\keywords { some, keywords }
\author { Your Name }
\copyright { Copyright &copy; 2026 Your Name }

\description { ... }
\introduction { ... }
\usage { ... }

\parameter { Parameter name } { Description. }

\make
```
Rules worth knowing:
- `\documentclass` must be the first command in the file.
- Script docs use `\script <id>` as their identifier command — `\title`
  is forbidden for script/tool/object docs (only generic docs use it).
- `\make` must be the literal last command in the file.
- No `\para` command — paragraphs are formed by leaving a blank line
  between text.
- `\` `{` `}` `[` `]` `%` are reserved and need escaping (`\{`, `\[`,
  etc.) to appear literally in body text — e.g. a plain-text range like
  `[-0.1, 0.1]` needs `\[-0.1, 0.1\]`, since `[` opens a parameter list.
- Em dash is three hyphens (`---`), en dash is two (`--`) — there's no
  `\unichar`-style command.
- `\e` (emphasis), `\s` (strong), `\c` (inline code font), `\center`,
  `\list { {item} {item} ... }`, `\subsection`/`\division` for nesting
  under `\usage`, are the commands you'll reach for most.

Full reference:
https://pixinsight.com/doc/docs/PIDocReference/PIDocReference.html

### `#feature-id` requirements for the Browse Documentation button — the big one

`Dialog.browseScriptDocumentation(scriptId)` is the standard mechanism
behind a script's "Browse Documentation" toolbar button:
```js
this.browseDocumentationButton = new ToolButton(this);
this.browseDocumentationButton.icon = this.scaledResource(":/process-interface/browse-documentation.png");
this.browseDocumentationButton.onClick = function() {
   if (!Dialog.browseScriptDocumentation("MyScriptName")) {
      (new MessageBox("<p>Documentation has not been installed.</p>",
         "My Script", StdIcon_Warning, StdButton_Ok)).execute();
   }
};
```
It opens `doc/scripts/<scriptId>/<scriptId>.html` from the install tree.
Per PixInsight's own official reference on update repositories: *"the
name of both the documentation folder and the .html documentation file
must be the same specified with the `#feature-id` directive in your
script's source code; otherwise the documentation won't be integrated."*

In practice, getting this working required **two** things together
(confirmed by live testing — a fix with only the first change did not
work):

1. **`#feature-id` needs the explicit id-prefix form**, not the bare
   `Category > Name` form:
   ```
   #feature-id  Category > Display Name                    ← bare form, breaks the doc button
   #feature-id  ScriptId : Category > Display Name          ← id-prefixed form, required
   ```
   `ScriptId` must match the string passed to
   `browseScriptDocumentation()` exactly. This was confirmed by checking
   every bundled PixInsight script that actually calls
   `browseScriptDocumentation` — 15 out of 15 use the id-prefixed form.

2. **Zero spaces anywhere in the entire `#feature-id` line** — not just
   before the colon, including the menu category and display name. All
   15 of those same confirmed-working scripts have zero spaces anywhere
   in their `#feature-id` line. A display name that reads more naturally
   with spaces (e.g. "Flat Vignetting Tuner") needs to become one word
   (`FlatVignettingTuner`) if the script calls
   `browseScriptDocumentation`.

Working example:
```
#feature-id    FlatVignettingTuner : FlatCorrection > FlatVignettingTuner
```

This exact symptom (`browseScriptDocumentation` returning `false` with
the documentation file correctly installed and independently openable,
permissions ruled out) also shows up in a PixInsight development forum
thread ("New script - adding documentation", April 2026) where even
PixInsight's own lead developer engaging in the thread didn't pin down
the precise cause — the original poster's own fix ("I'm not sure how but
my issue got fixed") matches the pattern above but wasn't explained in
those terms.

### Doc packaging: only ship the one HTML file

The CSS/JS/icon framework a compiled PIDoc page references
(`../../pidoc/css/...` etc.) is a **shared, install-wide folder that
ships with every full PixInsight installation** — a script's own
documentation package only needs to include its single
`doc/scripts/<ScriptName>/<ScriptName>.html` file, not the framework
itself (confirmed by checking a real bundled script's installed doc
folder, which contains only its own `.html` plus any doc-specific
`images/`).

### Update repository format (`updates.xri`)

A third-party repository, added via PixInsight's `Resources > Updates >
Manage Repositories`, is just a URL to a **folder** — PixInsight fetches
`<that-url>/updates.xri` from it. This repo's own repository lives at
```
https://raw.githubusercontent.com/mcgillca/FlatVignettingTuner/main/updates/
```
— a plain GitHub-hosted folder (`raw.githubusercontent.com`) works fine,
no dedicated server or GitHub Pages needed.

`updates.xri` (XRI 1.0 format):
```xml
<?xml version="1.0" encoding="UTF-8"?>
<xri version="1.0">
   <description><p>Repository description.</p></description>
   <platform os="all" arch="noarch" version="1.9.4:1.9.10">
      <package fileName="mypackage-20260727.zip" sha1="<sha1 of the zip>"
               type="script" releaseDate="20260727">
         <title>Package title</title>
         <description><p>What's in this release.</p></description>
      </package>
   </platform>
</xri>
```
`version="MIN:MAX"` on `<platform>` is a PixInsight-core-version
compatibility range. `sha1` is the SHA-1 of the zip file sitting next to
`updates.xri` in the same folder. `type="script"` is correct for PJSR
scripts (as opposed to `"module"` for compiled binaries).

The package zip's internal paths mirror the actual PixInsight
installation tree — installing is just extracting the zip over the
install directory:
```
src/scripts/<ScriptName>/<ScriptName>.js
src/scripts/<ScriptName>/<other dependency files>.jsh
doc/scripts/<ScriptName>/<ScriptName>.html
rsc/icons/script/<ScriptName>/<ScriptName>.svg    (optional toolbar icon)
```
Official reference:
https://pixinsight.com/doc/docs/PIRepositoryReference/PIRepositoryReference.html

**Signing**: real third-party repositories are typically signed — a
repository-level `<Signature developerId="...">` block at the end of
`updates.xri`, plus a per-file `.xsgn` code signature (PixInsight's own
XML "XSGN" format) alongside each installed `.js`. Done with the bundled
`SigningKeys` script (`Script > Development > SigningKeys`). Notably,
this does **not** require being a registered "Certified PixInsight
Developer" — there's a "Local signing identity" option tied to your own
PixInsight license that any licensed user can generate. PixInsight does
accept and install an **unsigned** repository — it shows a warning asking
whether to proceed anyway, rather than rejecting it outright.

---

Corrections and additions welcome — open an issue or PR.
