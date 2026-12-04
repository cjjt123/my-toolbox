// My Toolbox in-game captions (mytoolbox_overlay.dll).
// Loaded into a game ONLY after My Toolbox found no anti-cheat and the user said yes for that game.
// It hooks Direct3D 11's Present and draws the caption bar My Toolbox renders (shared memory, BGRA pixels with
// premultiplied alpha) over the bottom of the game's picture. Direct3D 11 only; other APIs are left alone.
// Unloads itself when My Toolbox sets the quit flag or goes away.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <dxgi.h>
#include <d3dcompiler.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")

struct Shared { // must match src/main/ingame.js
  uint32_t magic;     // 'MTCC'
  uint32_t version;   // 1
  uint32_t width, height, stride;
  uint32_t frame;     // bumps when the pixels change
  uint32_t visible;   // 0 = draw nothing
  uint32_t quit;      // 1 = unhook and unload
  uint32_t heartbeat; // bumps every second while My Toolbox runs
  uint32_t drawn;     // the overlay writes back: frames presented with captions (for the self test)
  uint32_t api;       // the overlay writes back: 11 = hooked Direct3D 11, 0 = not yet
  uint32_t reserved[5];
  // pixels follow: height rows of stride bytes
};
static const uint32_t MAGIC = 0x4343544D; // 'MTCC'
static const size_t MAP_SIZE = 64 + 1920 * 600 * 4;

typedef HRESULT(STDMETHODCALLTYPE *PresentFn)(IDXGISwapChain *, UINT, UINT);
typedef HRESULT(STDMETHODCALLTYPE *ResizeFn)(IDXGISwapChain *, UINT, UINT, UINT, DXGI_FORMAT, UINT);

static HMODULE g_self;
static HANDLE g_map;
static Shared *g_sh;
static void **g_vtable;
static PresentFn g_present;
static ResizeFn g_resize;
static volatile LONG g_inPresent;

// our D3D objects, made for the game's device on first Present
static ID3D11Device *g_dev;
static ID3D11DeviceContext *g_ctx;
static ID3D11VertexShader *g_vs;
static ID3D11PixelShader *g_ps;
static ID3D11BlendState *g_blend;
static ID3D11SamplerState *g_samp;
static ID3D11RasterizerState *g_rast;
static ID3D11DepthStencilState *g_depth;
static ID3D11Texture2D *g_tex;
static ID3D11ShaderResourceView *g_srv;
static ID3D11RenderTargetView *g_rtv;
static uint32_t g_texW, g_texH, g_lastFrame = 0xffffffff;
static bool g_failed;

template <class T> static void rel(T *&p) { if (p) { p->Release(); p = nullptr; } }

static const char *SHADER =
  "Texture2D t : register(t0); SamplerState s : register(s0);\n"
  "struct V { float4 p : SV_Position; float2 uv : TEXCOORD; };\n"
  "V vs(uint id : SV_VertexID) { V o; float2 uv = float2((id << 1) & 2, id & 2); o.uv = uv; o.p = float4(uv * float2(2, -2) + float2(-1, 1), 0, 1); return o; }\n"
  "float4 ps(V i) : SV_Target { return t.Sample(s, i.uv); }\n";

static bool makeResources(IDXGISwapChain *sc) {
  if (FAILED(sc->GetDevice(__uuidof(ID3D11Device), (void **)&g_dev))) return false; // not Direct3D 11
  g_dev->GetImmediateContext(&g_ctx);
  HMODULE dc = LoadLibraryW(L"d3dcompiler_47.dll");
  if (!dc) return false;
  typedef HRESULT(WINAPI * CompileFn)(LPCVOID, SIZE_T, LPCSTR, const D3D_SHADER_MACRO *, ID3DInclude *, LPCSTR, LPCSTR, UINT, UINT, ID3DBlob **, ID3DBlob **);
  CompileFn compile = (CompileFn)GetProcAddress(dc, "D3DCompile");
  if (!compile) return false;
  ID3DBlob *vsb = nullptr, *psb = nullptr, *err = nullptr;
  if (FAILED(compile(SHADER, strlen(SHADER), "cc", nullptr, nullptr, "vs", "vs_4_0", 0, 0, &vsb, &err))) return false;
  if (FAILED(compile(SHADER, strlen(SHADER), "cc", nullptr, nullptr, "ps", "ps_4_0", 0, 0, &psb, &err))) { vsb->Release(); return false; }
  g_dev->CreateVertexShader(vsb->GetBufferPointer(), vsb->GetBufferSize(), nullptr, &g_vs);
  g_dev->CreatePixelShader(psb->GetBufferPointer(), psb->GetBufferSize(), nullptr, &g_ps);
  vsb->Release(); psb->Release();
  D3D11_BLEND_DESC bd = {};
  bd.RenderTarget[0].BlendEnable = TRUE;
  bd.RenderTarget[0].SrcBlend = D3D11_BLEND_ONE; bd.RenderTarget[0].DestBlend = D3D11_BLEND_INV_SRC_ALPHA; bd.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
  bd.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE; bd.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA; bd.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
  bd.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
  g_dev->CreateBlendState(&bd, &g_blend);
  D3D11_SAMPLER_DESC sd = {}; sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
  sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP; sd.MaxLOD = D3D11_FLOAT32_MAX;
  g_dev->CreateSamplerState(&sd, &g_samp);
  D3D11_RASTERIZER_DESC rd = {}; rd.FillMode = D3D11_FILL_SOLID; rd.CullMode = D3D11_CULL_NONE; rd.DepthClipEnable = TRUE;
  g_dev->CreateRasterizerState(&rd, &g_rast);
  D3D11_DEPTH_STENCIL_DESC dd = {}; dd.DepthEnable = FALSE; dd.StencilEnable = FALSE;
  g_dev->CreateDepthStencilState(&dd, &g_depth);
  return g_vs && g_ps && g_blend && g_samp && g_rast && g_depth;
}

static void updateTexture() {
  if (!g_sh || g_sh->frame == g_lastFrame) return;
  uint32_t w = g_sh->width, h = g_sh->height;
  if (!w || !h || w > 1920 || h > 600) return;
  if (!g_tex || w != g_texW || h != g_texH) {
    rel(g_srv); rel(g_tex);
    D3D11_TEXTURE2D_DESC td = {}; td.Width = w; td.Height = h; td.MipLevels = 1; td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM; td.SampleDesc.Count = 1; td.Usage = D3D11_USAGE_DYNAMIC;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE; td.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    if (FAILED(g_dev->CreateTexture2D(&td, nullptr, &g_tex))) return;
    g_dev->CreateShaderResourceView(g_tex, nullptr, &g_srv);
    g_texW = w; g_texH = h;
  }
  D3D11_MAPPED_SUBRESOURCE m;
  if (FAILED(g_ctx->Map(g_tex, 0, D3D11_MAP_WRITE_DISCARD, 0, &m))) return;
  const uint8_t *src = (const uint8_t *)(g_sh + 1);
  for (uint32_t y = 0; y < h; y++) memcpy((uint8_t *)m.pData + y * m.RowPitch, src + y * g_sh->stride, w * 4);
  g_ctx->Unmap(g_tex, 0);
  g_lastFrame = g_sh->frame;
}

static void draw(IDXGISwapChain *sc) {
  if (g_failed) return;
  if (!g_dev && !makeResources(sc)) { g_failed = true; if (g_sh) g_sh->api = 0xffff; return; }
  if (g_sh) g_sh->api = 11;
  if (!g_sh || !g_sh->visible) return;
  updateTexture();
  if (!g_srv) return;
  if (!g_rtv) {
    ID3D11Texture2D *bb = nullptr;
    if (FAILED(sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void **)&bb))) return;
    g_dev->CreateRenderTargetView(bb, nullptr, &g_rtv);
    bb->Release();
    if (!g_rtv) return;
  }
  DXGI_SWAP_CHAIN_DESC scd; sc->GetDesc(&scd);
  float W = (float)scd.BufferDesc.Width, H = (float)scd.BufferDesc.Height;
  // the bar: up to 60% of the screen width, keeping its shape, 6% above the bottom
  float scale = (W * 0.6f) / g_texW; if (scale > H / 1080.0f * 1.4f) scale = H / 1080.0f * 1.4f;
  float w = g_texW * scale, h = g_texH * scale;
  D3D11_VIEWPORT vp = { (W - w) / 2, H - h - H * 0.06f, w, h, 0, 1 };

  // save the game's state that we touch
  ID3D11RenderTargetView *oRtv[8] = {}; ID3D11DepthStencilView *oDsv = nullptr;
  g_ctx->OMGetRenderTargets(8, oRtv, &oDsv);
  ID3D11BlendState *oBlend = nullptr; float oFactor[4]; UINT oMask; g_ctx->OMGetBlendState(&oBlend, oFactor, &oMask);
  ID3D11DepthStencilState *oDepth = nullptr; UINT oRef; g_ctx->OMGetDepthStencilState(&oDepth, &oRef);
  UINT nvp = D3D11_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT_PER_PIPELINE; D3D11_VIEWPORT oVp[D3D11_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT_PER_PIPELINE]; g_ctx->RSGetViewports(&nvp, oVp);
  ID3D11RasterizerState *oRast = nullptr; g_ctx->RSGetState(&oRast);
  ID3D11VertexShader *oVs = nullptr; g_ctx->VSGetShader(&oVs, nullptr, nullptr);
  ID3D11PixelShader *oPs = nullptr; g_ctx->PSGetShader(&oPs, nullptr, nullptr);
  ID3D11GeometryShader *oGs = nullptr; g_ctx->GSGetShader(&oGs, nullptr, nullptr);
  ID3D11HullShader *oHs = nullptr; g_ctx->HSGetShader(&oHs, nullptr, nullptr);
  ID3D11DomainShader *oDs = nullptr; g_ctx->DSGetShader(&oDs, nullptr, nullptr);
  ID3D11ShaderResourceView *oSrv = nullptr; g_ctx->PSGetShaderResources(0, 1, &oSrv);
  ID3D11SamplerState *oSamp = nullptr; g_ctx->PSGetSamplers(0, 1, &oSamp);
  ID3D11InputLayout *oLayout = nullptr; g_ctx->IAGetInputLayout(&oLayout);
  D3D11_PRIMITIVE_TOPOLOGY oTopo; g_ctx->IAGetPrimitiveTopology(&oTopo);

  g_ctx->OMSetRenderTargets(1, &g_rtv, nullptr);
  float f[4] = {0, 0, 0, 0}; g_ctx->OMSetBlendState(g_blend, f, 0xffffffff);
  g_ctx->OMSetDepthStencilState(g_depth, 0);
  g_ctx->RSSetViewports(1, &vp); g_ctx->RSSetState(g_rast);
  g_ctx->IASetInputLayout(nullptr); g_ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
  g_ctx->VSSetShader(g_vs, nullptr, 0); g_ctx->PSSetShader(g_ps, nullptr, 0);
  g_ctx->GSSetShader(nullptr, nullptr, 0); g_ctx->HSSetShader(nullptr, nullptr, 0); g_ctx->DSSetShader(nullptr, nullptr, 0);
  g_ctx->PSSetShaderResources(0, 1, &g_srv); g_ctx->PSSetSamplers(0, 1, &g_samp);
  g_ctx->Draw(3, 0);
  if (g_sh) g_sh->drawn++;

  // put it all back
  g_ctx->OMSetRenderTargets(8, oRtv, oDsv);
  g_ctx->OMSetBlendState(oBlend, oFactor, oMask);
  g_ctx->OMSetDepthStencilState(oDepth, oRef);
  g_ctx->RSSetViewports(nvp, oVp); g_ctx->RSSetState(oRast);
  g_ctx->VSSetShader(oVs, nullptr, 0); g_ctx->PSSetShader(oPs, nullptr, 0);
  g_ctx->GSSetShader(oGs, nullptr, 0); g_ctx->HSSetShader(oHs, nullptr, 0); g_ctx->DSSetShader(oDs, nullptr, 0);
  g_ctx->PSSetShaderResources(0, 1, &oSrv); g_ctx->PSSetSamplers(0, 1, &oSamp);
  g_ctx->IASetInputLayout(oLayout); g_ctx->IASetPrimitiveTopology(oTopo);
  for (auto &r : oRtv) rel(r);
  rel(oDsv); rel(oBlend); rel(oDepth); rel(oRast); rel(oVs); rel(oPs); rel(oGs); rel(oHs); rel(oDs); rel(oSrv); rel(oSamp); rel(oLayout);
}

static HRESULT STDMETHODCALLTYPE hkPresent(IDXGISwapChain *sc, UINT sync, UINT flags) {
  InterlockedIncrement(&g_inPresent);
  if (!(flags & DXGI_PRESENT_TEST)) { __try { draw(sc); } __except (EXCEPTION_EXECUTE_HANDLER) { g_failed = true; } }
  HRESULT r = g_present(sc, sync, flags);
  InterlockedDecrement(&g_inPresent);
  return r;
}
static HRESULT STDMETHODCALLTYPE hkResize(IDXGISwapChain *sc, UINT n, UINT w, UINT h, DXGI_FORMAT f, UINT fl) {
  rel(g_rtv); // the back buffer goes away
  return g_resize(sc, n, w, h, f, fl);
}

static void patch(int slot, void *fn) {
  DWORD old; VirtualProtect(&g_vtable[slot], sizeof(void *), PAGE_EXECUTE_READWRITE, &old);
  g_vtable[slot] = fn;
  VirtualProtect(&g_vtable[slot], sizeof(void *), old, &old);
}

// make a throw-away swap chain to find IDXGISwapChain's vtable (shared by every swap chain in the process)
static bool hook() {
  WNDCLASSEXW wc = { sizeof(wc) }; wc.lpfnWndProc = DefWindowProcW; wc.hInstance = g_self; wc.lpszClassName = L"MyToolboxCCDummy";
  RegisterClassExW(&wc);
  HWND hwnd = CreateWindowExW(0, wc.lpszClassName, L"", WS_OVERLAPPEDWINDOW, 0, 0, 8, 8, nullptr, nullptr, g_self, nullptr);
  DXGI_SWAP_CHAIN_DESC d = {}; d.BufferCount = 1; d.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM; d.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
  d.OutputWindow = hwnd; d.SampleDesc.Count = 1; d.Windowed = TRUE; d.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;
  IDXGISwapChain *sc = nullptr; ID3D11Device *dev = nullptr; ID3D11DeviceContext *ctx = nullptr;
  HRESULT hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &d, &sc, &dev, nullptr, &ctx);
  if (FAILED(hr)) hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &d, &sc, &dev, nullptr, &ctx);
  bool ok = false;
  if (SUCCEEDED(hr)) {
    g_vtable = *(void ***)sc;
    g_present = (PresentFn)g_vtable[8];  // IDXGISwapChain::Present
    g_resize = (ResizeFn)g_vtable[13];   // IDXGISwapChain::ResizeBuffers
    patch(8, (void *)hkPresent); patch(13, (void *)hkResize);
    ok = true;
  }
  rel(sc); rel(ctx); rel(dev);
  DestroyWindow(hwnd); UnregisterClassW(wc.lpszClassName, g_self);
  return ok;
}

static void unhook() {
  if (!g_vtable) return;
  patch(8, (void *)g_present); patch(13, (void *)g_resize);
  for (int i = 0; i < 200 && g_inPresent; i++) Sleep(5);
  Sleep(100);
  rel(g_rtv); rel(g_srv); rel(g_tex); rel(g_depth); rel(g_rast); rel(g_samp); rel(g_blend); rel(g_ps); rel(g_vs); rel(g_ctx); rel(g_dev);
}

static DWORD WINAPI worker(LPVOID) {
  wchar_t name[64]; swprintf(name, 64, L"Local\\MyToolboxCaptions_%u", GetCurrentProcessId());
  g_map = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
  if (g_map) g_sh = (Shared *)MapViewOfFile(g_map, FILE_MAP_ALL_ACCESS, 0, 0, MAP_SIZE);
  if (!g_sh || g_sh->magic != MAGIC || !hook()) { if (g_sh) UnmapViewOfFile(g_sh); if (g_map) CloseHandle(g_map); FreeLibraryAndExitThread(g_self, 1); }
  uint32_t lastBeat = g_sh->heartbeat; int quiet = 0;
  while (!g_sh->quit) { // also leave if My Toolbox stops beating for 10 s (it closed or crashed)
    Sleep(250);
    if (g_sh->heartbeat != lastBeat) { lastBeat = g_sh->heartbeat; quiet = 0; } else if (++quiet > 40) break;
  }
  g_sh->visible = 0;
  unhook();
  g_sh->api = 0;
  UnmapViewOfFile(g_sh); CloseHandle(g_map);
  FreeLibraryAndExitThread(g_self, 0);
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) { g_self = h; DisableThreadLibraryCalls(h); CloseHandle(CreateThread(nullptr, 0, worker, nullptr, 0, nullptr)); }
  return TRUE;
}
