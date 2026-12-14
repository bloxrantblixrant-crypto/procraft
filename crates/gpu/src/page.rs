//! The renderer in a page: a device from the browser's WebGPU, showing on the page's canvas.
//!
//! A page asks for its adapter and device and waits on neither: it has no thread of its own to wait
//! on one with (`jobs.rs`), the browser answering when it can instead. So [`Page::new`] is awaited
//! for its answer, and the page's frames are drawn between its own.

use crate::{Gpu, GpuError};

/// The renderer in a page: its device, and the surface over the page's canvas.
pub struct Page {
    pub gpu: Gpu,
    pub surface: wgpu::Surface<'static>,
    /// The format the page's canvas shows in.
    pub format: wgpu::TextureFormat,
    /// What the surface offers, asked once (it lasts as long as the surface does).
    caps: wgpu::SurfaceCapabilities,
    /// The pixels the canvas fills, as last configured.
    pub size: (u32, u32),
}

impl Page {
    /// The renderer for the page's `canvas`, filling it `width` × `height` pixels from now on: the
    /// browser's device, and the canvas's surface configured to fill it.
    pub async fn new(canvas: web_sys::HtmlCanvasElement, width: u32, height: u32) -> Result<Page, GpuError> {
        let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
        desc.backends = wgpu::Backends::BROWSER_WEBGPU;
        let instance = wgpu::Instance::new(desc);
        // (the canvas itself: wgpu's surface over it holds nothing of the page's window handles)
        let surface = instance
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
            .map_err(|e| GpuError::Surface(e.to_string()))?;
        // (the GPU the browser offers that can show on the canvas: one there, so nothing to choose)
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                force_fallback_adapter: false,
                compatible_surface: Some(&surface),
                apply_limit_buckets: false,
            })
            .await
            .map_err(|e| GpuError::NoAdapter(e.to_string()))?;
        let info = adapter.get_info();
        log::info!("GPU: {} ({:?}, driver {})", info.name, info.backend, info.driver);
        // (what the canvas's pipelines can be made with: the rest of what the adapter offers is
        // never asked for, so the device is as much as the page needs)
        let optional = wgpu::Features::PIPELINE_CACHE | wgpu::Features::TEXTURE_ADAPTER_SPECIFIC_FORMAT_FEATURES;
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("procraft"),
                required_features: adapter.features() & optional,
                required_limits: adapter.limits(),
                memory_hints: wgpu::MemoryHints::MemoryUsage,
                ..Default::default()
            })
            .await
            .map_err(|e| GpuError::Device(e.to_string()))?;
        let (stale, drawn) = (crate::clears_new_textures(&info), crate::draws_copies(&info));
        let gpu = Gpu::assembled(instance, adapter, device, queue, None, false, stale, drawn);
        let caps = surface.get_capabilities(&gpu.adapter);
        // (an 8-bit format first: one the canvas shows as it is drawn, re-encoding no colour)
        let eight_bit = [wgpu::TextureFormat::Bgra8Unorm, wgpu::TextureFormat::Rgba8Unorm];
        let format = eight_bit
            .into_iter()
            .find(|f| caps.formats.contains(f))
            .or_else(|| caps.formats.iter().copied().find(|f| !f.is_srgb()))
            .or_else(|| caps.formats.first().copied())
            .ok_or_else(|| GpuError::Surface("the page's canvas shows in no format".to_owned()))?;
        let mut page = Page { gpu, surface, format, caps, size: (0, 0) };
        page.resize(width, height);
        Ok(page)
    }

    /// Fills the page's canvas `width` × `height` pixels from now on.
    pub fn resize(&mut self, width: u32, height: u32) {
        let size = (width.max(1), height.max(1));
        if size == self.size {
            return;
        }
        self.size = size;
        let mut config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format: self.format,
            width: size.0,
            height: size.1,
            // (a page shows its frames in the order they are drawn: the one mode a browser takes)
            present_mode: wgpu::PresentMode::Fifo,
            desired_maximum_frame_latency: 1,
            alpha_mode: wgpu::CompositeAlphaMode::Auto,
            view_formats: Vec::new(),
            color_space: wgpu::SurfaceColorSpace::Auto,
        };
        if self.caps.alpha_modes.contains(&wgpu::CompositeAlphaMode::Opaque) {
            config.alpha_mode = wgpu::CompositeAlphaMode::Opaque;
        }
        self.surface.configure(&self.gpu.device, &config);
        log::info!("the page's canvas {}×{} {:?}", config.width, config.height, config.format);
    }

    /// The page's canvas for the next frame, unless the browser has none to give (it just changed
    /// size, or it is hidden).
    pub fn frame(&self) -> Option<wgpu::SurfaceTexture> {
        match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => Some(f),
            _ => None,
        }
    }

    /// Shows `frame` as drawn.
    pub fn present(&self, frame: wgpu::SurfaceTexture) {
        self.gpu.queue.present(frame);
    }
}
