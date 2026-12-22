# frozen_string_literal: true

module ::DiscourseWinterSnow
  class SnowController < ::ApplicationController
    requires_plugin DiscourseWinterSnow::PLUGIN_NAME

    before_action :ensure_logged_in, only: [:sweep]

    def status
      response.headers["Cache-Control"] = "no-store, private, max-age=0"
      response.headers["Vary"] = "Cookie"

      if current_user
        RateLimiter.new(current_user, "winter-snow-status", 30, 1.minute).performed!
      else
        RateLimiter.new(nil, "winter-snow-status-ip-#{request.remote_ip}", 30, 1.minute).performed!
      end

      service = ::DiscourseWinterSnow::WeatherService.new
      render json: service.status_for(current_user)
    end

    def sweep
      response.headers["Cache-Control"] = "no-store, private, max-age=0"
      RateLimiter.new(current_user, "winter-snow-sweep", 10, 1.minute).performed!
      token = params.require(:token).to_s

      service = ::DiscourseWinterSnow::WeatherService.new
      result = service.record_sweep!(current_user, token: token)

      if result[:ok] || result[:reason] == "too_early"
        render json: result
      else
        render json: result, status: 422
      end
    end
  end
end
