cmake_minimum_required(VERSION 3.22)
project(leagutility_obs_sidecar LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Point LIBOBS_ROOT to an unpacked OBS Studio SDK / fork build directory
set(LIBOBS_ROOT "" CACHE PATH "Path to libobs SDK / OBS Studio fork build output")

add_executable(leagutility-obs-sidecar
  src/main.cpp
)

if(WIN32)
  target_compile_definitions(leagutility-obs-sidecar PRIVATE
    WIN32_LEAN_AND_MEAN
    NOMINMAX
    _CRT_SECURE_NO_WARNINGS
  )
  target_link_libraries(leagutility-obs-sidecar PRIVATE ws2_32)
endif()

if(LIBOBS_ROOT)
  target_compile_definitions(leagutility-obs-sidecar PRIVATE LEAGUTILITY_WITH_LIBOBS=1)
  target_include_directories(leagutility-obs-sidecar PRIVATE
    "${LIBOBS_ROOT}/include"
  )
  target_link_directories(leagutility-obs-sidecar PRIVATE
    "${LIBOBS_ROOT}/lib"
    "${LIBOBS_ROOT}/bin/64bit"
  )
  target_link_libraries(leagutility-obs-sidecar PRIVATE obs)
else()
  message(STATUS "LIBOBS_ROOT not set — building protocol controller stub; pass -DLIBOBS_ROOT=... for full libobs linkage.")
endif()
