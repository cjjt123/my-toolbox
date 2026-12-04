// cctest.exe <seconds> <out.bmp>: a stand-in Direct3D 11 "game" for the self test. It draws a moving colour for
// <seconds>, then saves its last frame (after Present, so with My Toolbox's captions if they were drawn) to a BMP.
// It plays no sound and has no anti-cheat.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <stdio.h>
#include <math.h>
#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "user32.lib")

int wmain(int argc, wchar_t **argv) {
  int secs = argc > 1 ? _wtoi(argv[1]) : 10; const wchar_t *out = argc > 2 ? argv[2] : L"cctest.bmp";
  WNDCLASSW wc = {}; wc.lpfnWndProc = DefWindowProcW; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"cctest";
  RegisterClassW(&wc);
  // off the visible screen, like the other test windows
  HWND hwnd = CreateWindowExW(WS_EX_TOOLWINDOW, L"cctest", L"cctest", WS_POPUP, -3000, 0, 1280, 720, nullptr, nullptr, wc.hInstance, nullptr);
  ShowWindow(hwnd, SW_SHOWNOACTIVATE);
  DXGI_SWAP_CHAIN_DESC d = {}; d.BufferCount = 1; d.BufferDesc.Width = 1280; d.BufferDesc.Height = 720; d.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
  d.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; d.OutputWindow = hwnd; d.SampleDesc.Count = 1; d.Windowed = TRUE; d.SwapEffect = DXGI_SWAP_EFFECT_SEQUENTIAL /* keeps the picture after Present, so we can save it */;
  IDXGISwapChain *sc; ID3D11Device *dev; ID3D11DeviceContext *ctx;
  if (FAILED(D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &d, &sc, &dev, nullptr, &ctx))) return 2;
  ID3D11Texture2D *bb; sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void **)&bb);
  ID3D11RenderTargetView *rtv; dev->CreateRenderTargetView(bb, nullptr, &rtv); bb->Release();
  DWORD end = GetTickCount() + secs * 1000; int frame = 0;
  while (GetTickCount() < end) {
    MSG m; while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
    float t = frame++ / 60.0f, c[4] = { 0.15f + 0.1f * sinf(t), 0.35f, 0.25f + 0.1f * cosf(t), 1 };
    ctx->OMSetRenderTargets(1, &rtv, nullptr); ctx->ClearRenderTargetView(rtv, c);
    sc->Present(1, 0);
  }
  // the last frame, presented (My Toolbox draws inside Present), then read back
  sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void **)&bb);
  D3D11_TEXTURE2D_DESC td; bb->GetDesc(&td); td.Usage = D3D11_USAGE_STAGING; td.BindFlags = 0; td.CPUAccessFlags = D3D11_CPU_ACCESS_READ; td.MiscFlags = 0;
  ID3D11Texture2D *st; dev->CreateTexture2D(&td, nullptr, &st); ctx->CopyResource(st, bb);
  D3D11_MAPPED_SUBRESOURCE map; ctx->Map(st, 0, D3D11_MAP_READ, 0, &map);
  FILE *f = _wfopen(out, L"wb");
  BITMAPFILEHEADER fh = {}; BITMAPINFOHEADER ih = {};
  ih.biSize = sizeof(ih); ih.biWidth = td.Width; ih.biHeight = -(LONG)td.Height; ih.biPlanes = 1; ih.biBitCount = 32;
  fh.bfType = 0x4D42; fh.bfOffBits = sizeof(fh) + sizeof(ih); fh.bfSize = fh.bfOffBits + td.Width * td.Height * 4;
  fwrite(&fh, sizeof(fh), 1, f); fwrite(&ih, sizeof(ih), 1, f);
  for (UINT y = 0; y < td.Height; y++) { // RGBA -> BGRA
    unsigned char *row = (unsigned char *)map.pData + y * map.RowPitch;
    for (UINT x = 0; x < td.Width; x++) { unsigned char *p = row + x * 4, px[4] = { p[2], p[1], p[0], 255 }; fwrite(px, 4, 1, f); }
  }
  fclose(f); ctx->Unmap(st, 0);
  wprintf(L"saved %s after %d frames\n", out, frame);
  return 0;
}
