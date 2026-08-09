-- Loaded automatically by BeamNG when the mod is enabled.
local function onModActivated()
  setExtensionUnloadMode('beamngFsr', 'manual')
  extensions.load('beamngFsr')
end

local function onModDeactivated()
  extensions.unload('beamngFsr')
end

onModActivated()
