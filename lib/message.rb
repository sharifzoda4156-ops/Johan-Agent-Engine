module Message
  def self.for(resident, text)
    "#{resident['name']}, #{text}"
  end
end
