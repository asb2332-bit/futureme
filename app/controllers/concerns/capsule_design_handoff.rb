module CapsuleDesignHandoff
  THEMES = {
    "sage" => { background_color: "#E3E7DF", accent_color: "#202923" },
    "sunset" => { background_color: "#FFD0B5", accent_color: "#6F2540" },
    "night" => { background_color: "#202923", accent_color: "#F5E8C8" }
  }.freeze
  FONTS = %w[sans serif mono display].freeze
  UUID = /\A[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z/i

  private

  def save_capsule_design(user)
    design = session.fetch(:capsule_design)
    # A restored form can be submitted again with a different title or stationery.
    request_id = Digest::SHA256.hexdigest(design.values_at("request_id", "title", "theme", "font").to_json)
    user.with_lock do
      unless user.capsules.exists?(creation_request_id: request_id)
        if user.capsules.count >= Capsule::MAX_PER_USER
          flash[:alert] = "Your library is full. Remove a capsule to save this design."
          return root_path
        end

        theme = THEMES.fetch(design.fetch("theme")).merge(font: design.fetch("font"))
        user.capsules.create!(
          title: design["title"].presence || "Untitled capsule", message: "", draft: true,
          design: { theme: theme }, creation_request_id: request_id
        )
      end
    end
    session.delete(:capsule_design)
    home_path
  end
end
