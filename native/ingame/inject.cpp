// inject.exe <pid> <full path to mytoolbox_overlay.dll>
// Loads My Toolbox's caption add-on into one game. My Toolbox only runs this after its anti-cheat check found
// nothing and the user said yes for that game. Exit codes: 0 ok, 2 can't open the game, 3 can't write, 4 can't start.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <wchar.h>

int wmain(int argc, wchar_t **argv) {
  if (argc < 3) { fwprintf(stderr, L"usage: inject <pid> <dll>\n"); return 1; }
  DWORD pid = (DWORD)_wtoi(argv[1]);
  const wchar_t *dll = argv[2];
  HANDLE p = OpenProcess(PROCESS_CREATE_THREAD | PROCESS_QUERY_INFORMATION | PROCESS_VM_OPERATION | PROCESS_VM_WRITE | PROCESS_VM_READ, FALSE, pid);
  if (!p) { fwprintf(stderr, L"open failed %lu\n", GetLastError()); return 2; }
  size_t bytes = (wcslen(dll) + 1) * sizeof(wchar_t);
  void *mem = VirtualAllocEx(p, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if (!mem || !WriteProcessMemory(p, mem, dll, bytes, nullptr)) { fwprintf(stderr, L"write failed %lu\n", GetLastError()); CloseHandle(p); return 3; }
  LPTHREAD_START_ROUTINE load = (LPTHREAD_START_ROUTINE)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW");
  HANDLE t = CreateRemoteThread(p, nullptr, 0, load, mem, 0, nullptr);
  if (!t) { fwprintf(stderr, L"start failed %lu\n", GetLastError()); VirtualFreeEx(p, mem, 0, MEM_RELEASE); CloseHandle(p); return 4; }
  WaitForSingleObject(t, 10000);
  DWORD code = 0; GetExitCodeThread(t, &code); // the DLL's handle (low 32 bits), 0 if it didn't load
  CloseHandle(t); VirtualFreeEx(p, mem, 0, MEM_RELEASE); CloseHandle(p);
  if (!code) { fwprintf(stderr, L"the game didn't load it\n"); return 5; }
  return 0;
}
