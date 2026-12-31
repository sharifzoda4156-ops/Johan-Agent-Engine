require "net/http"
require "json"

class Gateway
  class Error < StandardError; end

  def initialize(url: ENV.fetch("SMS_URL"), key: ENV.fetch("SMS_KEY"))
    @uri = URI(url)
    @key = key
  end

  # POST {to, text}. The gateway queues the message and then answers.
  def deliver(phone, text)
    http = Net::HTTP.new(@uri.host, @uri.port)
    http.use_ssl = @uri.scheme == "https"
    http.read_timeout = 5
    req = Net::HTTP::Post.new(@uri, "Authorization" => "Bearer #{@key}", "Content-Type" => "application/json")
    req.body = JSON.generate(to: phone, text: text)
    res = http.request(req)
    raise Error, "gateway #{res.code}: #{res.body}" unless res.code == "200"
  end
end
