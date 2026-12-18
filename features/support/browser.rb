require 'capybara/cucumber'
require 'selenium-webdriver'
require 'socket'

# Every browser session must use the same Rails server; collaboration's gateway
# verifies against this address.
test_server = TCPServer.new('127.0.0.1', 0)
Capybara.server_host = '127.0.0.1'
Capybara.server_port = test_server.addr[1]
test_server.close

# Chrome 158 rejects the wildcard storage origin used by Capybara 3.40.
module ChromeResetFallback
  def reset!
    super
  rescue Selenium::WebDriver::Error::InvalidArgumentError => error
    raise unless error.message.include?("* is not a valid URL")

    quit
  end
end

class FutureMeChromeDriver < Capybara::Selenium::Driver
  private

  def specialize_driver
    super
    extend ChromeResetFallback
  end
end

Capybara.register_driver :chrome_headless do |app|
  options = Selenium::WebDriver::Chrome::Options.new
  options.add_argument('--headless=new')
  options.add_argument('--no-sandbox')
  options.add_argument('--disable-dev-shm-usage')

  FutureMeChromeDriver.new(app, browser: :chrome, options: options)
end

Capybara.default_driver = :chrome_headless
