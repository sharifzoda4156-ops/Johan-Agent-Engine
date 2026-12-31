#!/usr/bin/env ruby
require "csv"
require_relative "../lib/gateway"
require_relative "../lib/message"

text = ARGV[0] or abort "usage: send.rb TEXT"
gateway = Gateway.new
CSV.foreach(File.join(__dir__, "../data/residents.csv"), headers: true) do |r|
  gateway.deliver(r["phone"], Message.for(r, text))
  puts "sent #{r['flat']} #{r['phone']}"
end
puts "done"
