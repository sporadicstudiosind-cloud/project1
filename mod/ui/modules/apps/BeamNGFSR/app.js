// beamng-fsr - in-game configuration app.
//
// The app never talks to the native module directly. It calls into the Lua
// extension, which owns the two JSON files the native module reads and writes.
// Every control below is bound to a setting the native module actually acts
// on; nothing here is decorative.
angular.module('beamng.apps')
.directive('beamngFsr', ['$interval', 'bngApi', function ($interval, bngApi) {
  return {
    templateUrl: '/ui/modules/apps/BeamNGFSR/app.html',
    replace: true,
    restrict: 'EA',
    link: function (scope) {
      scope.status = null;
      scope.config = null;
      scope.connected = false;

      scope.upscalerOptions = [
        { value: 'off',  label: 'Off' },
        { value: 'auto', label: 'Auto' },
        { value: 'fsr3', label: 'FSR 3.1' },
        { value: 'fsr4', label: 'FSR 4' }
      ];
      scope.qualityOptions = [
        { value: 'native',            label: 'Native AA (1.0x)' },
        { value: 'quality',           label: 'Quality (1.5x)' },
        { value: 'balanced',          label: 'Balanced (1.7x)' },
        { value: 'performance',       label: 'Performance (2.0x)' },
        { value: 'ultra_performance', label: 'Ultra Performance (3.0x)' }
      ];
      scope.frameGenOptions = [
        { value: 'off',  label: 'Off' },
        { value: 'auto', label: 'Auto' },
        { value: 'fsr3', label: 'FSR 3 Frame Generation' },
        { value: 'fsr4', label: 'FSR 4 Frame Generation' }
      ];
      scope.logLevels = ['off', 'error', 'warn', 'info', 'debug', 'trace'];

      // A capability level drives both the badge text and whether the option
      // can be picked at all, so the UI can never offer something the GPU
      // cannot do.
      scope.levelOf = function (key) {
        if (!scope.status || !scope.status.capabilities) return 'unknown';
        var entry = scope.status.capabilities[key];
        return entry ? entry.level : 'unknown';
      };
      scope.reasonOf = function (key) {
        if (!scope.status || !scope.status.capabilities) return '';
        var entry = scope.status.capabilities[key];
        return entry ? entry.reason : '';
      };
      scope.optionDisabled = function (group, value) {
        if (value === 'off' || value === 'auto') return false;
        var key = (group === 'upscaler' ? 'upscaling_' : 'frame_generation_') + value;
        return scope.levelOf(key) === 'unsupported';
      };

      function refresh() {
        bngApi.engineLua('extensions.beamngFsr.getStatus()', function (data) {
          scope.$evalAsync(function () {
            scope.status = data || null;
            scope.connected = !!data;
          });
        });
        bngApi.engineLua('extensions.beamngFsr.getConfig()', function (data) {
          scope.$evalAsync(function () { scope.config = data || {}; });
        });
      }

      function quote(value) {
        return typeof value === 'string' ? '"' + value + '"' : String(value);
      }

      scope.set = function (path, value) {
        bngApi.engineLua(
          'extensions.beamngFsr.setSetting("' + path + '", ' + quote(value) + ')');
        // Read back rather than assuming: the native module clamps values and
        // the UI should show what was actually stored.
        $interval(refresh, 250, 1);
      };

      scope.resetHistory = function () {
        bngApi.engineLua('extensions.beamngFsr.resetHistory()');
      };

      var poll = $interval(refresh, 1000);
      refresh();
      scope.$on('$destroy', function () { $interval.cancel(poll); });
    }
  };
}]);
