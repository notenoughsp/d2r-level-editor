// d2r-camera: D2RLoader plugin that sets the game camera's zoom, yo, also way farther out than the game allows.
//
// How the game does it (D2RLoader 1.3.1-beta embedded game, see d2r-re catalog):
//   RVA 0x7BD350 (camera_translation.cpp) writes the zoom into camera+0x28 and hands that to
//   RVA 0xED71F0 (float* zoom, float dt), which eases the camera towards it. The zoom is 1.0 with mouse
//   and keyboard; only in controller mode the game takes cameraZoomSetting of controllersettings.json,
//   clamped to 1.0 .. 2.25 (bigger = closer), so no zooming out at all, bruh. This plugin writes its own zoom before 0xED71F0 runs, in
//   every mode and without the clamp, so values below 1 zoom out.
//
// Config: d2r-camera.ini next to the DLL (written by the editor export):
//   zoom=0.7        (1 = the game's own view, smaller = farther away, 0 = leave the game's zoom)

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>

#include <D2RLPlugin/api.h>

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

namespace {

constexpr std::uint32_t ZoomEaseRva = 0xED71F0;
// movss xmm3,[rcx+0Ch]; xorps xmm2,xmm2; movss xmm0,[rcx+10h]; subss xmm0,xmm3 (no rip-relative parts)
constexpr std::array<std::uint8_t, 17> ZoomEaseBytes{
    0xF3, 0x0F, 0x10, 0x59, 0x0C, 0x0F, 0x57, 0xD2, 0xF3, 0x0F, 0x10, 0x41, 0x10, 0xF3, 0x0F, 0x5C, 0xC3};

const D2RL::PluginInfo Info{
    .infoSize = D2RL::PluginInfoSize,
    .apiVersion = D2RL_PLUGIN_API_VERSION,
    .id = "d2r-camera",
    .name = "Camera Zoom",
    .version = "0.1.0",
    .author = "local",
    .description = "Sets the game camera's zoom, also farther out than the game allows.",
    .flags = D2RL::PluginFlags::Shared | D2RL::PluginFlags::NativeHooks,
    .reserved = {},
};

using ZoomEaseFn = void(__fastcall*)(float* zoom, float dt);
ZoomEaseFn Original = nullptr;
float Zoom = 0.0f;

void __fastcall ZoomEaseDetour(float* zoom, float dt) {
    if (Zoom > 0.0f && zoom) zoom[0] = Zoom;
    Original(zoom, dt);
}

std::string ConfigPath() {
    char path[MAX_PATH]{};
    HMODULE self{};
    GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                       reinterpret_cast<LPCSTR>(&ZoomEaseDetour), &self);
    GetModuleFileNameA(self, path, MAX_PATH);
    std::string p = path;
    return p.substr(0, p.find_last_of("\\/")) + "\\d2r-camera.ini";
}

void ReadConfig() {
    FILE* f = std::fopen(ConfigPath().c_str(), "r");
    if (!f) return;
    char line[256];
    while (std::fgets(line, sizeof line, f))
        if (!std::strncmp(line, "zoom=", 5)) Zoom = static_cast<float>(std::atof(line + 5));
    std::fclose(f);
    if (Zoom < 0.0f) Zoom = 0.0f;
    if (Zoom > 0.0f && Zoom < 0.2f) Zoom = 0.2f;  // farther than this the map is not drawn around the view
    if (Zoom > 3.0f) Zoom = 3.0f;
}

}  // namespace

D2RL_PLUGIN_EXPORT auto D2RLoaderGetPluginInfo() noexcept -> const D2RL::PluginInfo* { return &Info; }

D2RL_PLUGIN_EXPORT auto D2RLoaderLoadPlugin(const D2RL::PluginContext* context) noexcept -> bool {
    if (!D2RL::HasContext(context) || context->apiVersion < D2RL_PLUGIN_API_VERSION) return false;
    ReadConfig();
    if (Zoom <= 0.0f) {
        D2RL::LogInfo(context, "Camera Zoom: no zoom set in d2r-camera.ini");
        return true;
    }
    const bool ok = context->InstallInlineHook(
        D2RL::MakeInlineHook(ZoomEaseRva, ZoomEaseBytes.data(), static_cast<std::uint32_t>(ZoomEaseBytes.size()),
                             reinterpret_cast<void*>(&ZoomEaseDetour), reinterpret_cast<void**>(&Original)));
    if (!ok || !Original) {
        D2RL::LogError(context, "Camera Zoom: camera zoom function not found (unsupported game build); no hook installed.");
        return false;
    }
    D2RL::LogInfoF(context, "Camera Zoom: zoom %.2f", static_cast<double>(Zoom));
    return true;
}

D2RL_PLUGIN_EXPORT void D2RLoaderUnloadPlugin() noexcept {}
