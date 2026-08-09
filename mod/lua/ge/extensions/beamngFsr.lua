-- beamng-fsr - BeamNG-side bridge.
--
-- WHAT THIS FILE CAN AND CANNOT DO
-- --------------------------------
-- BeamNG's Lua environment is sandboxed: `ffi.load` and `package.loadlib` are
-- denied (confirmed by BeamNG's developers on the official forum), so this
-- extension cannot call into the native module and the native module cannot
-- call into it. Everything they share travels through JSON files in the user
-- folder:
--
--   settings/fsr/config.json  written here, read by the native module
--   settings/fsr/game.json    written here, read by the native module
--   settings/fsr/status.json  written by the native module, read here
--
-- That is fast enough for settings and camera intrinsics. It is deliberately
-- NOT used for per-frame data - see docs/feasibility.md.
--
-- Engine API names differ between BeamNG releases, so every engine call below
-- is probed rather than assumed. If a probe fails the corresponding field is
-- simply omitted and the native side reports it as unavailable, instead of the
-- mod publishing a plausible-looking wrong number.

local M = {}

local CONFIG_PATH = 'settings/fsr/config.json'
local GAME_PATH = 'settings/fsr/game.json'
local STATUS_PATH = 'settings/fsr/status.json'

local PUBLISH_INTERVAL = 0.25   -- seconds between game.json writes
local STATUS_INTERVAL = 1.0     -- seconds between status.json reads

local publishTimer = 0
local statusTimer = 0
local discontinuityCounter = 0
local lastStatus = nil
local lastCameraSignature = nil

--- Calls `fn` and returns its result, or nil when the call is unavailable or
--  throws. Used so a renamed engine function degrades to "unknown" instead of
--  breaking the extension.
local function try(fn, ...)
  if type(fn) ~= 'function' then return nil end
  local ok, result = pcall(fn, ...)
  if ok then return result end
  return nil
end

--- Vertical field of view in degrees.
--  BeamNG has moved this between core_camera and the global namespace across
--  releases, so several spellings are probed in order of preference.
local function readFovDegrees()
  if core_camera then
    local value = try(core_camera.getFovDeg)
    if type(value) == 'number' and value > 1 and value < 179 then return value end
    value = try(core_camera.getFov)
    if type(value) == 'number' and value > 1 and value < 179 then return value end
  end
  local value = try(rawget(_G, 'getCameraFovDeg'))
  if type(value) == 'number' and value > 1 and value < 179 then return value end
  return nil
end

--- Near/far clip planes. These are engine-side and are not exposed by any
--  documented Lua accessor, so the values come from the mod's own settings
--  file and default to BeamNG's shipped values. If a future release exposes
--  them, add the probe here and the native side needs no change.
local function readClipPlanes(config)
  local camera = (config and config.camera) or {}
  local near = tonumber(camera.near_override) or 0.1
  local far = tonumber(camera.far_override) or 10000.0
  if near <= 0 or far <= near then return nil, nil end
  return near, far
end

--- BeamNG only fills #VelocityBuffer when lighting quality is at least "low";
--  without motion vectors FSR cannot run, so the state is reported.
local function motionVectorsEnabled()
  local value = try(settings and settings.getValue, 'GraphicLightingQuality')
  if type(value) == 'number' then return value >= 1 end
  if type(value) == 'string' then return value ~= '0' and value:lower() ~= 'lowest' end
  -- Unknown: report true and let the native side's own detection decide, since
  -- guessing false would disable the mod on a false negative.
  return true
end

local function readConfig()
  local ok, data = pcall(jsonReadFile, CONFIG_PATH)
  if ok and type(data) == 'table' then return data end
  return {}
end

local function writeConfig(config)
  local ok, err = pcall(jsonWriteFile, CONFIG_PATH, config, true)
  if not ok then
    log('E', 'beamngFsr', 'could not write ' .. CONFIG_PATH .. ': ' .. tostring(err))
    return false
  end
  return true
end

--- Publishes the slow-changing game state the native module needs.
local function publishGameState(dt)
  publishTimer = publishTimer + dt
  if publishTimer < PUBLISH_INTERVAL then return end
  publishTimer = 0

  local config = readConfig()
  local fov = readFovDegrees()
  local near, far = readClipPlanes(config)

  -- A change of camera parameters is itself a history discontinuity for a
  -- temporal upscaler, so the counter moves with it.
  local signature = tostring(fov) .. '/' .. tostring(near) .. '/' .. tostring(far)
  if lastCameraSignature ~= nil and signature ~= lastCameraSignature then
    discontinuityCounter = discontinuityCounter + 1
  end
  lastCameraSignature = signature

  local state = {
    beamng_version = try(rawget(_G, 'beamng_versionb')) or try(rawget(_G, 'beamng_version')) or '',
    renderer = tostring(try(rawget(_G, 'getGraphicsApi')) or 'unknown'),
    motion_vectors_enabled = motionVectorsEnabled(),
    -- No shipping BeamNG release exposes projection jitter to mods. Reporting
    -- false is what tells the native side to pass a zero jitter offset to FSR
    -- rather than a sequence the renderer is not applying.
    applies_jitter = false,
    discontinuity_counter = discontinuityCounter,
  }
  if fov and near and far then
    state.camera = { near = near, far = far, fov_vertical_degrees = fov }
  end

  pcall(jsonWriteFile, GAME_PATH, state, true)
end

local function refreshStatus(dt)
  statusTimer = statusTimer + dt
  if statusTimer < STATUS_INTERVAL then return end
  statusTimer = 0
  local ok, data = pcall(jsonReadFile, STATUS_PATH)
  lastStatus = (ok and type(data) == 'table') and data or nil
end

-- ---------------------------------------------------------------------------
-- Public API, called from the UI app through bngApi.engineLua
-- ---------------------------------------------------------------------------

--- Returns the last status published by the native module, or nil when the
--  module is not loaded. The UI shows an explanatory message in that case.
function M.getStatus()
  return lastStatus
end

function M.getConfig()
  return readConfig()
end

--- Sets one dotted key, e.g. setSetting('frame_generation.mode', 'fsr3').
function M.setSetting(path, value)
  if type(path) ~= 'string' or path == '' then return false end
  local config = readConfig()
  local node = config
  local parts = {}
  for part in path:gmatch('[^%.]+') do parts[#parts + 1] = part end
  for i = 1, #parts - 1 do
    if type(node[parts[i]]) ~= 'table' then node[parts[i]] = {} end
    node = node[parts[i]]
  end
  node[parts[#parts]] = value
  return writeConfig(config)
end

--- Tells the native module to drop its temporal history, e.g. after a
--  teleport that the automatic detection would not catch.
function M.resetHistory()
  discontinuityCounter = discontinuityCounter + 1
  publishTimer = PUBLISH_INTERVAL
end

-- ---------------------------------------------------------------------------
-- Engine hooks
-- ---------------------------------------------------------------------------

function M.onExtensionLoaded()
  log('I', 'beamngFsr', 'beamng-fsr bridge loaded')
  publishGameState(PUBLISH_INTERVAL)
  return true
end

function M.onUpdate(dtReal)
  local dt = dtReal or 0
  publishGameState(dt)
  refreshStatus(dt)
end

-- Every one of these is a hard break in temporal history: reusing the previous
-- frame across them is what produces the smeared first frames people report
-- after a map load or a camera switch.
function M.onClientStartMission() M.resetHistory() end
function M.onClientEndMission() M.resetHistory() end
function M.onVehicleSwitched() M.resetHistory() end
function M.onCameraModeChanged() M.resetHistory() end
function M.onSettingsChanged() M.resetHistory() end

return M
