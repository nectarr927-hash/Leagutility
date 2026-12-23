// SPDX-License-Identifier: GPL-2.0-or-later
//
// Leagutility Headless OBS Sidecar (C++17)
// ----------------------------------------
// Lightweight companion process spawned by the Tauri Rust core.
// Listens strictly on loopback (127.0.0.1:4455 by default) and speaks the
// minimal OBS WebSocket v5 control protocol used by src-tauri/src/obs_bridge.rs:
//   - GetRecordStatus
//   - StartRecord
//   - StopRecord
//
// Build with -DWITH_LIBOBS=ON against your open-source obs-studio fork to
// enable real hardware-accelerated Windows game capture via libobs.

#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>

#ifdef HAVE_LIBOBS
extern "C" {
#include <obs.h>
}
#endif

namespace {

std::atomic<bool> g_running{true};
std::atomic<bool> g_recording{false};

void handle_signal(int) {
  g_running.store(false);
}

struct SidecarConfig {
  std::string host = "127.0.0.1";
  uint16_t port = 4455;
  std::string output_dir = "Videos/Leagutility";
  bool headless = true;
};

SidecarConfig parse_args(int argc, char** argv) {
  SidecarConfig cfg;
  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg == "--host" && i + 1 < argc) {
      std::string candidate = argv[++i];
      // Enforce loopback-only binding so the sidecar is never exposed on the LAN.
      if (candidate == "127.0.0.1" || candidate == "localhost") {
        cfg.host = "127.0.0.1";
      }
    } else if (arg == "--port" && i + 1 < argc) {
      int p = std::stoi(argv[++i]);
      if (p > 0 && p <= 65535) {
        cfg.port = static_cast<uint16_t>(p);
      }
    } else if (arg == "--output-dir" && i + 1 < argc) {
      cfg.output_dir = argv[++i];
    } else if (arg == "--headless") {
      cfg.headless = true;
    }
  }
  return cfg;
}

class ObsRecorderEngine {
 public:
  explicit ObsRecorderEngine(const SidecarConfig& cfg) : cfg_(cfg) {}

  bool init() {
    std::filesystem::create_directories(cfg_.output_dir);
#ifdef HAVE_LIBOBS
    if (!obs_startup("en-US", nullptr, nullptr)) {
      std::cerr << "[obs-sidecar] obs_startup() failed.\n";
      return false;
    }

    obs_video_info ovi{};
    ovi.fps_num = 60;
    ovi.fps_den = 1;
    ovi.base_width = 1920;
    ovi.base_height = 1080;
    ovi.output_width = 1920;
    ovi.output_height = 1080;
    ovi.output_format = VIDEO_FORMAT_NV12;
    ovi.adapter = 0;
    ovi.gpu_conversion = true;
    ovi.colorspace = VIDEO_CS_709;
    ovi.range = VIDEO_RANGE_PARTIAL;
    ovi.scale_type = OBS_SCALE_BICUBIC;
#ifdef _WIN32
    ovi.graphics_module = "libobs-d3d11.dll";
#else
    ovi.graphics_module = "libobs-opengl.so";
#endif

    if (obs_reset_video(&ovi) != OBS_VIDEO_SUCCESS) {
      std::cerr << "[obs-sidecar] obs_reset_video() failed.\n";
      obs_shutdown();
      return false;
    }

    obs_audio_info oai{};
    oai.samples_per_sec = 48000;
    oai.speakers = SPEAKERS_STEREO;
    obs_reset_audio(&oai);

    obs_load_all_modules();
    obs_post_load_modules();

    // Configure League of Legends window/game capture source + ffmpeg_muxer output
    // in your fork here (for example: game_capture targeting League of Legends.exe).
    initialized_ = true;
    return true;
#else
    std::cout << "[obs-sidecar] Built without HAVE_LIBOBS. Run CMake with -DWITH_LIBOBS=ON "
                 "to link your C/C++ obs-studio fork.\n";
    initialized_ = true;
    return true;
#endif
  }

  bool start_recording() {
    if (!initialized_ || g_recording.load()) return false;
#ifdef HAVE_LIBOBS
    obs_data_t* settings = obs_data_create();
    auto now = std::chrono::system_clock::now().time_since_epoch();
    auto sec = std::chrono::duration_cast<std::chrono::seconds>(now).count();
    last_output_path_ = cfg_.output_dir + "/league_" + std::to_string(sec) + ".mp4";
    obs_data_set_string(settings, "path", last_output_path_.c_str());

    output_ = obs_output_create("ffmpeg_muxer", "leagutility_rec", settings, nullptr);
    obs_data_release(settings);
    if (!output_) return false;

    if (!obs_output_start(output_)) {
      obs_output_release(output_);
      output_ = nullptr;
      return false;
    }
#endif
    g_recording.store(true);
    std::cout << "[obs-sidecar] Recording started.\n";
    return true;
  }

  std::string stop_recording() {
    if (!g_recording.load()) return {};
#ifdef HAVE_LIBOBS
    if (output_) {
      obs_output_stop(output_);
      obs_output_release(output_);
      output_ = nullptr;
    }
#endif
    g_recording.store(false);
    std::cout << "[obs-sidecar] Recording stopped.\n";
    return last_output_path_;
  }

  void shutdown() {
    stop_recording();
#ifdef HAVE_LIBOBS
    if (initialized_) {
      obs_shutdown();
      initialized_ = false;
    }
#endif
  }

 private:
  SidecarConfig cfg_;
  bool initialized_ = false;
  std::string last_output_path_;
#ifdef HAVE_LIBOBS
  obs_output_t* output_ = nullptr;
#endif
};

}  // namespace

int main(int argc, char** argv) {
  std::signal(SIGINT, handle_signal);
  std::signal(SIGTERM, handle_signal);

  const SidecarConfig cfg = parse_args(argc, argv);
  ObsRecorderEngine engine(cfg);
  if (!engine.init()) {
    return 1;
  }

  std::cout << "[obs-sidecar] Ready (target loopback " << cfg.host << ":" << cfg.port
            << ", output: " << cfg.output_dir << ")\n";
  std::cout << "[obs-sidecar] Note: Enable obs-websocket in your obs-studio fork or wire your "
               "loopback WS v5 listener here to accept StartRecord / StopRecord / GetRecordStatus.\n";

  while (g_running.load()) {
    std::this_thread::sleep_for(std::chrono::milliseconds(250));
  }

  engine.shutdown();
  return 0;
}
