# SPDX-License-Identifier: GPL-2.0-or-later
cmake_minimum_required(VERSION 3.22)
project(leagutility-obs-sidecar LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

option(WITH_LIBOBS "Link against a local C/C++ obs-studio fork (libobs)" OFF)
set(LIBOBS_INCLUDE_DIR "" CACHE PATH "Path to obs-studio/libobs headers")
set(LIBOBS_LIBRARY "" CACHE FILEPATH "Path to compiled obs.lib / libobs.so")

add_executable(leagutility-obs-sidecar src/main.cpp)

if(WIN32)
  target_link_libraries(leagutility-obs-sidecar PRIVATE ws2_32)
  target_compile_definitions(leagutility-obs-sidecar PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)
endif()

if(WITH_LIBOBS)
  if(NOT LIBOBS_INCLUDE_DIR OR NOT LIBOBS_LIBRARY)
    message(FATAL_ERROR "Set -DLIBOBS_INCLUDE_DIR and -DLIBOBS_LIBRARY when WITH_LIBOBS=ON.")
  endif()
  target_compile_definitions(leagutility-obs-sidecar PRIVATE HAVE_LIBOBS=1)
  target_include_directories(leagutility-obs-sidecar PRIVATE "${LIBOBS_INCLUDE_DIR}")
  target_link_libraries(leagutility-obs-sidecar PRIVATE "${LIBOBS_LIBRARY}")
endif()
