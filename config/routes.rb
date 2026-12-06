Rails.application.routes.draw do
  get "up" => "rails/health#show", as: :rails_health_check

  get "/login", to: "sessions#new", as: :login
  post "/login", to: "sessions#create"
  post "/logout", to: "sessions#destroy", as: :logout
  get "/signup", to: "registrations#new", as: :signup
  post "/signup", to: "registrations#create"
  get "/auth/google_oauth2/callback", to: "oauth#create"
  get "/auth/failure", to: "oauth#failure"
  get "/admin", to: "admin#index", as: :admin
  get "/privacy", to: "legal#privacy", as: :privacy
  get "/terms", to: "legal#terms", as: :terms
  get "/shared/capsules/:id", to: "shared_capsules#show", as: :capsule_invitation_link
  get "/collaborator-invitations/:id", to: "collaborator_invitations#show", as: :collaborator_invitation
  post "/collaborator-invitations/:id", to: "collaborator_invitations#create"
  post "/capsules/:id/delete", to: "capsule_deletions#create"
  post "/rails/active_storage/direct_uploads", to: "direct_uploads#create"

  namespace :api do
    post "collaboration/verify", to: "collaborations#verify"
    resource :session, only: :show
    resources :uploads, only: :create
    resources :capsules, only: %i[index create show update destroy] do
      post "open", to: "capsules#open"
      get "media", to: "capsule_media#index"
      post "media", to: "capsule_media#create"
      delete "media/:id", to: "capsule_media#destroy", as: :medium
      post "seal_schedule", to: "capsules#schedule_seal"
      delete "seal_schedule", to: "capsules#cancel_seal"
      resource :collaboration_session, only: :create
      resource :message_sections, only: %i[show update], controller: "capsule_messages"
      resources :collaborators, only: %i[create destroy]
    end
  end

  get "/home", to: "home#show", as: :home
  post "/design", to: "capsule_designs#create", as: :capsule_design
  get "/index.html", to: "capsule_designs#new"
  root "capsule_designs#new"
end
