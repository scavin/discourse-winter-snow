import { withPluginApi } from "discourse/lib/plugin-api";
import { isActiveDate } from "../lib/winter-snow-core";

export default {
  name: "discourse-winter-snow",

  initialize(container) {
    const siteSettings = container.lookup("service:site-settings");
    if (
      !siteSettings?.winter_snow_enabled ||
      !isActiveDate(siteSettings.winter_snow_active_dates, new Date(), {
        padDays: 1,
      })
    ) {
      return;
    }

    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      return;
    }

    import("../lib/winter-snow-engine")
      .then(({ setupWinterSnow }) => {
        withPluginApi("0.11.0", (api) => {
          setupWinterSnow(api, siteSettings);
        });
      })
      .catch(() => {
        // Fail quietly if the dynamic chunk cannot be loaded
      });
  },
};
