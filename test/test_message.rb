require "minitest/autorun"
require_relative "../lib/message"

class TestMessage < Minitest::Test
  def test_greeting
    assert_equal "Али, привет", Message.for({ "name" => "Али" }, "привет")
  end
end
