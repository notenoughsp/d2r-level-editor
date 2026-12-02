// D2R Level Editor as one file: this stub carries the whole program folder (D2REditor.exe,
// runtime\, app\) appended to itself. On the first start of a build it unpacks it to
// %LOCALAPPDATA%\D2R Level Editor\program-<build id>\ and from then on starts it from there.
//
// Appended data (tools/build_app.py --single), after the stub:
//   records: u32 path length, UTF-8 path (relative, '/' separated), u64 size, the file's bytes
//   trailer: u64 offset of the first record, u64 build id, 8 bytes "D2RSFX01"
// Data (maps, settings): data_path.txt in the payload (own copy: the source checkout), else
// %LOCALAPPDATA%\D2R Level Editor\data, which stays when a newer build is unpacked.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace {

const wchar_t* kTitle = L"D2R Level Editor";
const char kMagic[8] = {'D', '2', 'R', 'S', 'F', 'X', '0', '1'};
HWND g_splash = nullptr;

void Fail(const std::wstring& msg) {
  if (g_splash) DestroyWindow(g_splash);
  MessageBoxW(nullptr, msg.c_str(), kTitle, MB_ICONERROR | MB_OK);
  ExitProcess(1);
}

void Splash(const wchar_t* text) {
  int w = 420, h = 90;
  int x = (GetSystemMetrics(SM_CXSCREEN) - w) / 2, y = (GetSystemMetrics(SM_CYSCREEN) - h) / 2;
  g_splash = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_TOPMOST, L"STATIC", text,
                             WS_POPUP | WS_BORDER | SS_CENTER | SS_CENTERIMAGE, x, y, w, h, nullptr, nullptr,
                             GetModuleHandleW(nullptr), nullptr);
  HFONT f = CreateFontW(-16, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
  SendMessageW(g_splash, WM_SETFONT, (WPARAM)f, TRUE);
  ShowWindow(g_splash, SW_SHOW);
  UpdateWindow(g_splash);
  MSG m;
  while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
}

bool Exists(const std::wstring& p) { return GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES; }

void RemoveTree(const std::wstring& dir) {
  if (!Exists(dir)) return;
  std::wstring from = dir + L'\0';
  SHFILEOPSTRUCTW op{};
  op.wFunc = FO_DELETE;
  op.pFrom = from.c_str();
  op.fFlags = FOF_NO_UI;
  SHFileOperationW(&op);
}

std::wstring Widen(const std::string& s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring w(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
  return w;
}

std::string Narrow(const std::wstring& w) {
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string s(n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), n, nullptr, nullptr);
  return s;
}

void MakeDirs(const std::wstring& path) {  // every folder of a file path
  for (size_t i = 3; i < path.size(); ++i)
    if (path[i] == L'\\') CreateDirectoryW(path.substr(0, i).c_str(), nullptr);
}

struct Reader {
  HANDLE h;
  bool Read(void* out, DWORD n) {
    DWORD got = 0;
    return ReadFile(h, out, n, &got, nullptr) && got == n;
  }
};

// Unpacks the records between first and end into dir. Returns false on a broken file.
bool Unpack(HANDLE self, std::uint64_t first, std::uint64_t end, const std::wstring& dir) {
  LARGE_INTEGER pos{};
  pos.QuadPart = (LONGLONG)first;
  SetFilePointerEx(self, pos, nullptr, FILE_BEGIN);
  Reader r{self};
  std::vector<char> buf(1 << 20);
  std::uint64_t at = first;
  while (at < end) {
    std::uint32_t len = 0;
    std::uint64_t size = 0;
    if (!r.Read(&len, 4) || len == 0 || len > 4096) return false;
    std::string name(len, '\0');
    if (!r.Read(name.data(), len) || !r.Read(&size, 8)) return false;
    if (name.find("..") != std::string::npos || name[0] == '/' || name.find(':') != std::string::npos) return false;
    std::wstring path = dir + L"\\" + Widen(name);
    for (auto& c : path)
      if (c == L'/') c = L'\\';
    MakeDirs(path);
    HANDLE out = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (out == INVALID_HANDLE_VALUE) return false;
    std::uint64_t left = size;
    bool ok = true;
    while (left && ok) {
      DWORD n = (DWORD)std::min<std::uint64_t>(left, buf.size());
      DWORD w = 0;
      ok = r.Read(buf.data(), n) && WriteFile(out, buf.data(), n, &w, nullptr) && w == n;
      left -= n;
    }
    CloseHandle(out);
    if (!ok) return false;
    at += 4 + len + 8 + size;
  }
  return true;
}

}  // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  wchar_t me[MAX_PATH * 4];
  GetModuleFileNameW(nullptr, me, ARRAYSIZE(me));
  HANDLE self = CreateFileW(me, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
  if (self == INVALID_HANDLE_VALUE) Fail(L"Could not read the program file.");
  LARGE_INTEGER size{};
  GetFileSizeEx(self, &size);
  struct {
    std::uint64_t first, id;
    char magic[8];
  } trailer{};
  LARGE_INTEGER pos{};
  pos.QuadPart = size.QuadPart - (LONGLONG)sizeof(trailer);
  SetFilePointerEx(self, pos, nullptr, FILE_BEGIN);
  DWORD got = 0;
  if (!ReadFile(self, &trailer, sizeof(trailer), &got, nullptr) || got != sizeof(trailer) ||
      std::memcmp(trailer.magic, kMagic, 8) != 0)
    Fail(L"This program file is incomplete (the editor is missing from it). Download it again.");

  PWSTR local = nullptr;
  if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) Fail(L"No local app data folder.");
  const std::wstring root = std::wstring(local) + L"\\D2R Level Editor";
  CoTaskMemFree(local);
  wchar_t idText[32];
  wsprintfW(idText, L"%08x%08x", (unsigned)(trailer.id >> 32), (unsigned)trailer.id);
  const std::wstring dir = root + L"\\program-" + idText;
  CreateDirectoryW(root.c_str(), nullptr);

  if (!Exists(dir + L"\\ready.txt")) {
    Splash(L"D2R Level Editor: unpacking (only at the first start) …");
    const std::wstring tmp = dir + L".tmp";
    RemoveTree(tmp);
    CreateDirectoryW(tmp.c_str(), nullptr);
    if (!Unpack(self, trailer.first, (std::uint64_t)size.QuadPart - sizeof(trailer), tmp))
      Fail(L"Unpacking the editor failed (disk full, or the file is damaged).\n\n" + tmp);
    // the data: the payload's data_path.txt (own copy), else a folder that outlives the builds
    if (!Exists(tmp + L"\\data_path.txt")) {
      const std::wstring data = root + L"\\data";
      CreateDirectoryW(data.c_str(), nullptr);
      const std::string text = Narrow(data) + "\n";
      HANDLE h = CreateFileW((tmp + L"\\data_path.txt").c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr);
      DWORD w = 0;
      if (h != INVALID_HANDLE_VALUE) {
        WriteFile(h, text.data(), (DWORD)text.size(), &w, nullptr);
        CloseHandle(h);
      }
    }
    CloseHandle(CreateFileW((tmp + L"\\ready.txt").c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr));
    RemoveTree(dir);
    if (!MoveFileExW(tmp.c_str(), dir.c_str(), 0)) Fail(L"Could not set up the editor in\n" + dir);
    // older builds: their folders go (a folder in use stays until the next time)
    WIN32_FIND_DATAW fd;
    HANDLE f = FindFirstFileW((root + L"\\program-*").c_str(), &fd);
    if (f != INVALID_HANDLE_VALUE) {
      do {
        const std::wstring other = root + L"\\" + fd.cFileName;
        if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && other != dir) RemoveTree(other);
      } while (FindNextFileW(f, &fd));
      FindClose(f);
    }
    DestroyWindow(g_splash);
    g_splash = nullptr;
  }
  CloseHandle(self);

  STARTUPINFOW si{sizeof(si)};
  PROCESS_INFORMATION pi{};
  std::wstring cmd = L"\"" + dir + L"\\D2REditor.exe\"";
  if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, dir.c_str(), &si, &pi))
    Fail(L"Could not start the editor:\n" + cmd);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return 0;
}
