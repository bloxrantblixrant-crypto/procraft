//! ProCraft in a page: the app's engine and renderer, painting in the canvas a browser shows.
//!
//! A page hands its canvas to [`Paint::open`] (awaited for the browser's device), and its pointer
//! to [`Paint::begin`], [`Paint::to`] and [`Paint::end`] in the document's pixels: a stroke is laid
//! by the app's own brush engine, on the app's own canvas, and the page shows it.

#![cfg(target_arch = "wasm32")]

use procraft_engine::document::Document;
use procraft_engine::geom::Vec2;
use procraft_engine::stroke::Stamp;
use procraft_engine::view::View;
use procraft_gpu::{Canvas, Page, StrokeStyle, StrokeTool, Target};
use wasm_bindgen::prelude::wasm_bindgen;

/// The painting in a page: its document, its canvas, and the stroke under the pointer.
#[wasm_bindgen]
pub struct Paint {
    page: Page,
    doc: Document,
    canvas: Canvas,
    /// Where the open stroke last laid a stamp, document pixels.
    last: Option<Vec2>,
    /// The colour a stroke paints in, linear RGB.
    colour: [f32; 3],
    /// Its size, document pixels across.
    diameter: f32,
}

#[wasm_bindgen]
impl Paint {
    /// The painting in `canvas`, `width` × `height` pixels from now on: a white document as large
    /// as the canvas is, fitted into it.
    pub async fn open(canvas: web_sys::HtmlCanvasElement, width: u32, height: u32) -> Result<Paint, String> {
        let width = width.max(1);
        let height = height.max(1);
        let page = Page::new(canvas, width, height).await.map_err(|e| e.to_string())?;
        let doc = Document::new(width, height);
        let canvas = Canvas::new(&page.gpu, &doc).map_err(|e| e.to_string())?;
        let mut paint = Paint { page, doc, canvas, last: None, colour: srgb(24, 24, 28), diameter: 24.0 };
        paint.draw()?;
        Ok(paint)
    }

    /// Begins a stroke at (`x`, `y`), document pixels, by a pen at `pressure` (1: full).
    pub fn begin(&mut self, x: f32, y: f32, pressure: f32) -> Result<(), String> {
        self.canvas.begin_stroke(self.doc.current(), StrokeStyle::new(StrokeTool::Paint, self.colour, 1.0));
        self.last = None;
        self.to(x, y, pressure)
    }

    /// Lays the open stroke on to (`x`, `y`), document pixels, a stamp every half a brush across.
    pub fn to(&mut self, x: f32, y: f32, pressure: f32) -> Result<(), String> {
        let radius = (self.diameter / 2.0).max(0.5);
        let mut stamps = Vec::new();
        match self.last {
            Some(last) => {
                let (dx, dy) = (x - last.x, y - last.y);
                let distance = (dx * dx + dy * dy).sqrt();
                let count = usize::try_from(lossy(distance / radius)).unwrap_or(usize::MAX).min(256);
                for n in 1..=count {
                    let t = n as f32 * radius / distance.max(1e-6);
                    stamps.push(Stamp::round(Vec2::new(last.x + dx * t, last.y + dy * t), radius, pressure));
                }
            }
            None => stamps.push(Stamp::round(Vec2::new(x, y), radius, pressure)),
        }
        if !stamps.is_empty() {
            self.canvas.add_stamps(&stamps);
        }
        self.last = Some(Vec2::new(x, y));
        self.draw()
    }

    /// Ends the open stroke.
    pub fn end(&mut self) -> Result<(), String> {
        self.last = None;
        self.canvas.end_stroke();
        self.draw()
    }

    /// Takes back the last stroke.
    pub fn undo(&mut self) -> Result<(), String> {
        self.canvas.undo();
        self.draw()
    }

    /// Paints from now on in `r`, `g`, `b` (0..255, sRGB).
    pub fn set_colour(&mut self, r: u8, g: u8, b: u8) {
        self.colour = srgb(r, g, b);
    }

    /// Paints from now on with a brush `diameter` document pixels across.
    pub fn set_diameter(&mut self, diameter: f32) {
        self.diameter = diameter.clamp(1.0, 160.0);
    }

    /// Fills the page's canvas `width` × `height` pixels from now on.
    pub fn resize(&mut self, width: u32, height: u32) -> Result<(), String> {
        self.page.resize(width, height);
        self.draw()
    }

    /// Draws the document into the page's canvas, fitted and centred.
    fn draw(&mut self) -> Result<(), String> {
        let Some(frame) = self.page.frame() else { return Ok(()) };
        let view = frame.texture.create_view(&procraft_gpu::wgpu::TextureViewDescriptor::default());
        let (width, height) = self.page.size;
        let to_screen = View::fit((self.doc.width(), self.doc.height()), (width, height)).to_screen();
        self.canvas.render(
            &self.page.gpu,
            &mut self.doc,
            Some(Target {
                view: &view,
                format: self.page.format,
                size: (width, height),
                to_screen,
                surround: [0.0; 3],
                grid: None,
                selection: None,
                backdrop: None,
                convert: None,
                lut: None,
                crisp_from: 1.0,
                look: None,
                traced: false,
            }),
        );
        self.page.present(frame);
        Ok(())
    }
}

/// `value` as a whole number (a float too big for one is the largest).
fn lossy(value: f32) -> f64 {
    f64::from(value)
}

/// `r`, `g`, `b` (0..255, sRGB) in the linear RGB a stroke is laid in.
fn srgb(r: u8, g: u8, b: u8) -> [f32; 3] {
    /// One channel (0..255) in linear.
    fn linear(v: u8) -> f32 {
        let v = f32::from(v) / 255.0;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    }
    [linear(r), linear(g), linear(b)]
}
