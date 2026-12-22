# frozen_string_literal: true

DiscourseWinterSnow::Engine.routes.draw do
  get "/status" => "snow#status"
  post "/sweep" => "snow#sweep"
end
