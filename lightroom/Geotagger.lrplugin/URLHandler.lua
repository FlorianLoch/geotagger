local geotagger = require "Geotagger"

return {
    URLHandler = function(url)
        geotagger.run(function()
            local port, code = url:match("^lightroom://app%.geotagger%.lightroom/apply%?port=(%d+)&code=([%x%-]+)$")
            if port and code then geotagger.applyBatch(port, code) end
        end)
    end,
}
