#engine v8

// PreviewControl.jsh
// Copied unmodified from PixInsight's own bundled Toolbox script
// (/Applications/PixInsight/src/scripts/Toolbox/PixInsightToolsPreviewControl.jsh),
// which is also reused as-is by PixInsight's own CombineImages.js. A
// self-contained, pannable/zoomable image preview control that can be
// embedded directly inside a Dialog via `new PreviewControl(this)`.
//
// Usage: previewControl.SetPreview(image, view, metadata) renders `image`
// (applying `view`'s current screen transfer function/STF if `view` is
// given) into the control.

class PreviewControl extends Frame
{
   constructor(parent)
   {
      super(parent);

      // -----------------------------
      // STATE
      // -----------------------------
      this.bitmap = null;

      this.onCustomPaintScope = undefined;
      this.onCustomPaint = undefined;

      this.scale = 1.0;
      this.minScale = 0.01;
      this.maxScale = 12.0;

      this.panning = false;
      this.panStartCursor = new Point(0,0);
      this.panStartScroll = new Point(0,0);

      this.dragging = false;
      this.dragStart = new Point(0,0);
      this.dragEnd = new Point(0,0);

      // -----------------------------
      // SCROLLBOX
      // -----------------------------
      this.defaultCursor = StdCursor.OpenHand;
      this.scrollbox = new ScrollBox(this);
      this.scrollbox.autoScroll = true;
      this.scrollbox.tracking = true;
      this.scrollbox.cursor = new Cursor(this.defaultCursor);
      this.scrollbox.viewport.cursor = new Cursor(this.defaultCursor);

      // -----------------------------
      // BUTTONS
      // -----------------------------
      this.btnZoomIn = new ToolButton(this);
      this.btnZoomIn.icon = this.scaledResource(":/icons/zoom-in.png");
      this.btnZoomIn.onPress = () => this.zoomIn();

      this.btnZoomOut = new ToolButton(this);
      this.btnZoomOut.icon = this.scaledResource(":/icons/zoom-out.png");
      this.btnZoomOut.onPress = () => this.zoomOut();

      this.btnFit = new ToolButton(this);
      this.btnFit.icon = this.scaledResource(":/icons/zoom-1-1.png");
      this.btnFit.onPress = () => this.zoomToFit();

      this.buttons = new HorizontalSizer();
      this.buttons.margin = 4;
      this.buttons.spacing = 4;
      this.buttons.add(this.btnZoomIn);
      this.buttons.add(this.btnZoomOut);
      this.buttons.add(this.btnFit);
      this.buttons.addStretch();

      // -----------------------------
      // VIEWPORT EVENTS
      // -----------------------------
      this.scrollbox.viewport.onPaint = (x0,y0,x1,y1) =>
      {
         const g = new Graphics(this.scrollbox.viewport);

         g.fillRect(x0,y0,x1,y1, new Brush(0xff202020));

         if (this.bitmap)
         {
            let vw = this.scrollbox.viewport.width;
            let vh = this.scrollbox.viewport.height;

            let iw = this.bitmap.width * this.scale;
            let ih = this.bitmap.height * this.scale;

            let ox = (vw - iw) / 2;
            let oy = (vh - ih) / 2;

            // scroll offset
            if (this.scrollbox.maxHorizontalScrollPosition > 0)
               ox = -this.scrollbox.horizontalScrollPosition;

            if (this.scrollbox.maxVerticalScrollPosition > 0)
               oy = -this.scrollbox.verticalScrollPosition;

            g.translateTransformation(ox, oy);
            g.scaleTransformation(this.scale, this.scale);

            g.drawBitmap(0, 0, this.bitmap);

            if (this.onCustomPaint) {
               g.antialiasing = true;
               this.onCustomPaint.call(this.onCustomPaintScope, g, x0, y0, x1, y1);
            }

         }

         // rectangle overlay
         if (this.dragging)
         {
            g.resetTransformation();

            const x0r = Math.min(this.dragStart.x, this.dragEnd.x);
            const y0r = Math.min(this.dragStart.y, this.dragEnd.y);
            const x1r = Math.max(this.dragStart.x, this.dragEnd.x);
            const y1r = Math.max(this.dragStart.y, this.dragEnd.y);

            g.fillRect(x0r,y0r,x1r,y1r, new Brush(0x40ffffff));
            g.pen = new Pen(0xffffffff,1);
            g.drawRect(x0r,y0r,x1r,y1r);
         }

         g.end();
      };

      this._firstShowDone = false;

      this.scrollbox.viewport.onResize = (wNew, hNew, wOld, hOld) =>
      {
         if (!this._firstShowDone && this.bitmap)
         {
            this._firstShowDone = true;
            this.zoomToFit();
         }
      };

      this.scrollbox.viewport.onMousePress = (x,y,button,buttons,modifiers) =>
      {
         if (button == MouseButton.Left)
         {
            if (modifiers & KeyModifier.Shift)
            {
               // Zoom rectangle
               this.dragging = true;
               this.dragStart = new Point(x,y);
               this.dragEnd = new Point(x,y);

               this.scrollbox.cursor = new Cursor(StdCursor.Cross);
               this.scrollbox.viewport.cursor = new Cursor(StdCursor.Cross);
            }
            else
            {
               // Panning
               this.panning = true;
               this.panStartCursor = new Point(x,y);
               this.panStartScroll = new Point(
                  this.scrollbox.horizontalScrollPosition,
                  this.scrollbox.verticalScrollPosition
               );

               this.scrollbox.cursor = new Cursor(this.defaultCursor);
               this.scrollbox.viewport.cursor = new Cursor(this.defaultCursor);
            }
         }
         else if (button == MouseButton.Right)
         {
            this.zoomToFit();
         }
      };

      this.scrollbox.viewport.onMouseMove = (x,y,buttons,modifiers) =>
      {
         //  ZoomRect
         if (this.dragging)
         {
            this.dragEnd = new Point(x,y);
            this.scrollbox.viewport.update();
            return;
         }

         //  Panning
         if (this.panning)
         {
            this.scrollbox.horizontalScrollPosition =
               this.panStartScroll.x - (x - this.panStartCursor.x);

            this.scrollbox.verticalScrollPosition =
               this.panStartScroll.y - (y - this.panStartCursor.y);

            return;
         }

         if (modifiers & KeyModifier.Shift)
         {
            this.scrollbox.cursor = new Cursor(StdCursor.Cross);
            this.scrollbox.viewport.cursor = new Cursor(StdCursor.Cross);
         }
         else
         {
            this.scrollbox.cursor = new Cursor(this.defaultCursor);
            this.scrollbox.viewport.cursor = new Cursor(this.defaultCursor);
         }
      };

      this.scrollbox.viewport.onMouseRelease = (x,y,button,buttons,modifiers) =>
      {
         // ZoomRect fertig
         if (this.dragging)
         {
            this.dragEnd = new Point(x,y);

            const x0 = Math.min(this.dragStart.x, this.dragEnd.x);
            const y0 = Math.min(this.dragStart.y, this.dragEnd.y);
            const x1 = Math.max(this.dragStart.x, this.dragEnd.x);
            const y1 = Math.max(this.dragStart.y, this.dragEnd.y);

            const w = x1 - x0;
            const h = y1 - y0;

            if (w > 6 && h > 6)
               this.zoomToRect({ x0, y0, width: w, height: h });

            this.dragging = false;
         }

         // Pan Ende
         if (this.panning)
         {
            this.panning = false;
         }

         this.scrollbox.cursor = new Cursor(this.defaultCursor);
         this.scrollbox.viewport.cursor = new Cursor(this.defaultCursor);

         this.scrollbox.viewport.update();
      };

      this.scrollbox.viewport.onMouseWheel = (x, y, delta, buttons, modifiers) =>
      {
         // normalize delta (Windows ~120, mac small float)
         const step = delta / 120.0;

         // base speed
         let speed = 0.05;

         // optional: Ctrl = faster
         if (modifiers & KeyModifier.Control)
            speed = 0.2;

         // exponential scaling → smooth + consistent
         const factor = Math.pow(1 + speed, step);

         this.updateZoom(
            this.scale * factor,
            new Point(x, y)
         );
      };

      // -----------------------------
      // LAYOUT
      // -----------------------------
      this.sizer = new VerticalSizer();
      this.sizer.margin = 4;
      this.sizer.spacing = 4;
      this.sizer.add(this.buttons);
      this.sizer.add(this.scrollbox);

      this.setScaledMinSize(640, 480);
   }

   // =========================================================
   // IMAGE HANDLING
   // =========================================================
   setImage(bitmap)
   {
      this.bitmap = bitmap;
      this.fitToWindow();
      this.scrollbox.viewport.update();
   }

   // =========================================================
   // ZOOM CORE
   // =========================================================
   updateZoom(newScale, anchor) {
      if (!this.bitmap)
         return;

      const oldScale = this.scale;

      this.scale = Math.max(this.minScale, Math.min(this.maxScale, newScale));

      //  SAFE DEFAULT (NO ReferenceError possible)
      let ax, ay;

      if (anchor !== undefined && anchor !== null)
      {
         ax = anchor.x;
         ay = anchor.y;
      }
      else
      {
         ax = this.scrollbox.viewport.width / 2;
         ay = this.scrollbox.viewport.height / 2;
      }

      const sx = (ax + this.scrollbox.horizontalScrollPosition) / oldScale;
      const sy = (ay + this.scrollbox.verticalScrollPosition) / oldScale;

      this.scrollbox.horizontalScrollPosition = sx * this.scale - ax;
      this.scrollbox.verticalScrollPosition   = sy * this.scale - ay;

      this._updateScrollBounds();
      this.scrollbox.viewport.update();
   }

   _computeMinScale() {
      if (!this.bitmap)
         return 0.01;

      const vw = this.scrollbox.viewport.width;
      const vh = this.scrollbox.viewport.height;

      if (vw <= 0 || vh <= 0)
         return 0.01;

      const iw = this.bitmap.width;
      const ih = this.bitmap.height;

      const fitScale = Math.min(vw / iw, vh / ih);

      // fallback safety
      return Math.max(0.0001, fitScale);
   }

   _updateScrollBounds() {
      if (!this.bitmap) return;

      this.minScale = this._computeMinScale();

      const w = this.bitmap.width * this.scale;
      const h = this.bitmap.height * this.scale;

      this.scrollbox.maxHorizontalScrollPosition =
         Math.max(0, w - this.scrollbox.viewport.width);

      this.scrollbox.maxVerticalScrollPosition =
         Math.max(0, h - this.scrollbox.viewport.height);
   }

   zoomIn()  { this.updateZoom(this.scale * 1.25); }
   zoomOut() { this.updateZoom(this.scale / 1.25); }

   // =========================================================
   // FIT VIEW
   // =========================================================
   zoomToFit() {
      if (!this.bitmap) return;

      const vw = this.scrollbox.viewport.width;
      const vh = this.scrollbox.viewport.height;

      const iw = this.bitmap.width;
      const ih = this.bitmap.height;

      const s = Math.min(vw / iw, vh / ih);

      this.updateZoom(s);

      this.scrollbox.horizontalScrollPosition = 0;
      this.scrollbox.verticalScrollPosition = 0;
      this.scrollbox.viewport.update();
   }

   forceRedraw() {
      this.scrollbox.viewport.update();
   };

   // =========================================================
   // ZOOM TO RECT
   // =========================================================
   zoomToRect(r) {
      if (!this.bitmap) return;

      const vw = this.scrollbox.viewport.width;
      const vh = this.scrollbox.viewport.height;

      const scale = this.scale;

      const iw = this.bitmap.width  * scale;
      const ih = this.bitmap.height * scale;

      // --- DETERMINE DRAW OFFSET (IDENTICAL TO onPaint) ---
      let ox = (vw - iw) / 2;
      let oy = (vh - ih) / 2;

      if (this.scrollbox.maxHorizontalScrollPosition > 0)
         ox = -this.scrollbox.horizontalScrollPosition;

      if (this.scrollbox.maxVerticalScrollPosition > 0)
         oy = -this.scrollbox.verticalScrollPosition;

      // --- RECT CENTER (viewport space) ---
      const vcx = r.x0 + r.width  / 2;
      const vcy = r.y0 + r.height / 2;

      // --- CONVERT TO IMAGE SPACE (NOW CORRECT) ---
      const icx = (vcx - ox) / scale;
      const icy = (vcy - oy) / scale;

      // --- NEW SCALE ---
      const newScale = Math.min(vw / r.width, vh / r.height);
      this.scale = Math.max(this.minScale, Math.min(this.maxScale, newScale));

      // --- UPDATE BOUNDS ---
      this._updateScrollBounds();

      const newIW = this.bitmap.width  * this.scale;
      const newIH = this.bitmap.height * this.scale;

      // --- NEW OFFSET AFTER SCALE ---
      let nox = (vw - newIW) / 2;
      let noy = (vh - newIH) / 2;

      if (this.scrollbox.maxHorizontalScrollPosition > 0)
         nox = -this.scrollbox.horizontalScrollPosition;

      if (this.scrollbox.maxVerticalScrollPosition > 0)
         noy = -this.scrollbox.verticalScrollPosition;

      // --- CENTER TARGET ---
      this.scrollbox.horizontalScrollPosition = icx * this.scale - vw / 2;
      this.scrollbox.verticalScrollPosition   = icy * this.scale - vh / 2;

      // --- CLAMP ---
      this.scrollbox.horizontalScrollPosition = Math.max(
         0,
         Math.min(this.scrollbox.horizontalScrollPosition, this.scrollbox.maxHorizontalScrollPosition)
      );

      this.scrollbox.verticalScrollPosition = Math.max(
         0,
         Math.min(this.scrollbox.verticalScrollPosition, this.scrollbox.maxVerticalScrollPosition)
      );

      this.scrollbox.viewport.update();
   }

   SetPreview(image, view, metadata) {
      this.previewImage = image;

      let bmp = image.render();

      if (view && view.window)
         view.window.applyColorTransformation(bmp);

      let oldWidth = 0;
      let oldHeight = 0;
      if (this.bitmap) {
         oldWidth = this.bitmap.width;
         oldHeight = this.bitmap.height;
      } else {
         oldWidth = bmp.width;
         oldHeight = bmp.height;
      }

      this.bitmap = bmp;
      this.metadata = metadata;
      this.NoImage = false;

      // IMPORTANT: reset state first
      this.dragging = false;

      // CRITICAL FIX: bounds + clamp scroll
      this._updateScrollBounds();

      this.scrollbox.horizontalScrollPosition = Math.max(0, Math.min(
         this.scrollbox.horizontalScrollPosition,
         this.scrollbox.maxHorizontalScrollPosition
      ));

      this.scrollbox.verticalScrollPosition = Math.max(0, Math.min(
         this.scrollbox.verticalScrollPosition,
         this.scrollbox.maxVerticalScrollPosition
      ));

      // redraw
      this.scrollbox.viewport.update();

      // force layout update BEFORE zoom
      if (this.bitmap.width !== oldWidth || this.bitmap.height !== oldHeight) {
         this.zoomToFit();
      }

      this.forceRedraw();
   }

   SetZoomOutLimit() {
       if (this.metadata != null) {

           let scaleX = Math.ceil(this.metadata.width / this.scrollbox.viewport.width);
           let scaleY = Math.ceil(this.metadata.height / this.scrollbox.viewport.height);
           let scale = Math.max(scaleX, scaleY);
           this.zoomOutLimit = -scale + 2;
       }
    };


}
