local LrApplication = import "LrApplication"
local LrBinding = import "LrBinding"
local LrDialogs = import "LrDialogs"
local LrFunctionContext = import "LrFunctionContext"
local LrHttp = import "LrHttp"
local LrPathUtils = import "LrPathUtils"
local LrPrefs = import "LrPrefs"
local LrTasks = import "LrTasks"
local LrView = import "LrView"
local json = require "dkjson"

local geotagger = {}
local appName = "GPS Recorder - Image Tagger"
local prefs = LrPrefs.prefsForPlugin()
local defaultPort = 4179
local photoExtensions = {
    dng = true, arw = true, nef = true, cr2 = true, cr3 = true, crw = true,
    heic = true, jpg = true, jpeg = true,
}

local function validatePort(value)
    local port = tonumber(value)
    if not port or port % 1 ~= 0 or port < 1 or port > 65535 then
        error("Enter a port between 1 and 65535.", 0)
    end
    return port
end

local function baseUrl(port)
    return "http://127.0.0.1:" .. validatePort(port)
end

local function request(port, path, body)
    local url = baseUrl(port) .. "/api/lightroom" .. path
    local response, headers
    if body then
        response, headers = LrHttp.post(url, json.encode(body), {
            { field = "Content-Type", value = "application/json" },
        }, "POST", 10)
    else
        response, headers = LrHttp.get(url, nil, 10)
    end
    local status = headers and headers.status
    if not status then
        error("Start Image Tagger in your terminal and check the plug-in connection port.", 0)
    end
    local payload = type(response) == "string" and json.decode(response)
    if status < 200 or status >= 300 then
        error(type(payload) == "table" and payload.message or "Image Tagger returned HTTP " .. status .. ".", 0)
    end
    if type(payload) ~= "table" then error("Image Tagger returned an invalid response.", 0) end
    return payload
end

local function prompt(title, caption, initial, action)
    local value
    LrFunctionContext.callWithContext("Image Tagger dialog", function(context)
        local properties = LrBinding.makePropertyTable(context)
        properties.value = initial
        local factory = LrView.osFactory()
        local result = LrDialogs.presentModalDialog({
            title = title,
            actionVerb = action,
            contents = factory:column {
                bind_to_object = properties,
                spacing = factory:control_spacing(),
                factory:static_text { title = caption },
                factory:edit_field { value = LrView.bind("value"), width_in_chars = 44 },
            },
        })
        if result == "ok" then value = properties.value end
    end)
    return value
end

local function readGps(gps, altitude)
    if type(gps) ~= "table" or type(gps.latitude) ~= "number" or type(gps.longitude) ~= "number" then return nil end
    return {
        latitude = gps.latitude,
        longitude = gps.longitude,
        elevation = type(altitude) == "number" and altitude or nil,
    }
end

local function photoGps(photo)
    return readGps(photo:getRawMetadata("gps"), photo:getRawMetadata("gpsAltitude"))
end

local function sameGps(a, b)
    return a and b and math.abs(a.latitude - b.latitude) < 0.00001
        and math.abs(a.longitude - b.longitude) < 0.00001
        and (b.elevation == nil or (a.elevation ~= nil and math.abs(a.elevation - b.elevation) < 0.1))
end

function geotagger.run(action)
    LrTasks.startAsyncTask(function()
        local ok, detail = LrTasks.pcall(action)
        if not ok then LrDialogs.message(appName, tostring(detail), "warning") end
    end)
end

function geotagger.configure()
    local port = prompt("Image Tagger connection", "Image Tagger's local port", tostring(prefs.port or defaultPort), "Save")
    if port then prefs.port = validatePort(port) end
end

function geotagger.sendSelection()
    local catalog = LrApplication.activeCatalog()
    if not catalog:getTargetPhoto() then
        LrDialogs.message(appName, "Select the photos to geotag in the Library.", "info")
        return
    end
    local selected = catalog:getTargetPhotos()
    local metadata = catalog:batchGetRawMetadata(selected, { "path", "uuid", "gps", "gpsAltitude" })
    local photos = {}
    local skipped = 0
    for _, photo in ipairs(selected) do
        local item = metadata[photo]
        local extension = item and item.path and item.path:match("%.([^%.\\/]+)$")
        extension = extension and extension:lower()
        if item and item.uuid and photoExtensions[extension] then
            photos[#photos + 1] = {
                path = item.path,
                uuid = item.uuid,
                gps = readGps(item.gps, item.gpsAltitude) or json.null,
            }
        else
            skipped = skipped + 1
        end
    end
    if #photos == 0 then
        LrDialogs.message(appName, "Select at least one photo in a supported format.", "info")
        return
    end
    if skipped > 0 then
        local choice = LrDialogs.confirm("Open Image Tagger",
            skipped .. " of the selected items are unsupported. Open the remaining " .. #photos .. " in Image Tagger?",
            "Open Image Tagger", "Cancel")
        if choice ~= "ok" then return end
    end
    local port = prefs.port or defaultPort
    local response = request(port, "/selections", { catalog = catalog:getPath(), photos = photos })
    LrHttp.openUrlInBrowser(baseUrl(port) .. "/#lightroom-selection=" .. response.code)
end

local function result(entry, status, message, gps)
    return { id = entry.id, status = status, message = message, gps = gps }
end

local function prepare(catalog, entries)
    local writes = {}
    local results = {}
    for _, entry in ipairs(entries) do
        local photo
        if entry.uuid then
            photo = catalog:findPhotoByUuid(entry.uuid)
        else
            photo = catalog:findPhotoByPath(entry.path)
        end
        if not photo then
            results[#results + 1] = result(entry, "skipped", "Photo not found in this Lightroom catalog")
        else
            local gps = photoGps(photo)
            if sameGps(gps, entry.position) then
                results[#results + 1] = result(entry, "skipped", "Catalog coordinates already match", gps)
            elseif gps and not entry.replaceExisting then
                results[#results + 1] = result(entry, "skipped", "Keeping existing Lightroom GPS", gps)
            else
                writes[#writes + 1] = { entry = entry, photo = photo }
            end
        end
    end
    return writes, results
end

local function unchangedCatalog(path)
    if LrApplication.activeCatalog():getPath() ~= path then
        error("Open the catalog that supplied these photos before applying the batch.", 0)
    end
end

local function apply(catalog, writes, results)
    if #writes == 0 then return end
    LrFunctionContext.callWithContext("Apply Image Tagger GPS", function(context)
        local progress = LrDialogs.showModalProgressDialog({
            title = "Apply Image Tagger GPS",
            caption = "Writing GPS to the catalog…",
            cannotCancel = true,
            functionContext = context,
        })
        local total = #writes * 2
        local function advance(count)
            progress:setPortionComplete(count, total)
            if count % 10 == 0 then LrTasks.yield() end
        end
        advance(0)

        local ok, status = LrTasks.pcall(function()
            return catalog:withWriteAccessDo("Apply Image Tagger GPS", function()
                for index, item in ipairs(writes) do
                    local position = item.entry.position
                    item.photo:setRawMetadata("gps", { latitude = position.latitude, longitude = position.longitude })
                    if position.elevation ~= nil then
                        item.photo:setRawMetadata("gpsAltitude", position.elevation)
                    end
                    advance(index)
                end
            end, { timeout = 15 })
        end)

        if not ok or status ~= "executed" then
            local message = ok and "Lightroom catalog was busy. Prepare the batch again." or tostring(status)
            for _, item in ipairs(writes) do
                results[#results + 1] = result(item.entry, "failed", message)
            end
        else
            progress:setCaption("Verifying updated coordinates…")
            LrTasks.yield()
            for index, item in ipairs(writes) do
                local checked, gps = LrTasks.pcall(photoGps, item.photo)
                if checked and sameGps(gps, item.entry.position) then
                    results[#results + 1] = result(item.entry, "written", "GPS verified in Lightroom catalog", gps)
                else
                    results[#results + 1] = result(item.entry, "failed", "Could not verify GPS in Lightroom after the write")
                end
                advance(#writes + index)
            end
        end
        progress:done()
    end)
end

function geotagger.applyBatch(port, code)
    if type(code) ~= "string" or #code ~= 36 or not code:match("^[%x%-]+$") then
        error("Paste the batch code shown in Image Tagger.", 0)
    end
    local route = "/batches/" .. code
    local plan = request(port, route .. "/plan")
    local catalog = LrApplication.activeCatalog()
    local path = catalog:getPath()
    if plan.catalog and path ~= plan.catalog then
        error("Open " .. LrPathUtils.leafName(plan.catalog) .. " before applying the batch.", 0)
    end
    local writes, results = prepare(catalog, plan.entries)
    if #writes > 0 then
        local updateCount = #writes
        local skipCount = #results
        local summary = "Catalog: " .. LrPathUtils.leafName(path) .. "\n" ..
            updateCount .. (updateCount == 1 and " photo to update" or " photos to update")
        if skipCount > 0 then
            summary = summary .. "\nLightroom will skip " .. skipCount .. (skipCount == 1 and " photo." or " photos.")
        end
        local choice = LrDialogs.confirm("Apply Image Tagger GPS", summary, "Apply GPS", "Cancel")
        if choice ~= "ok" then return end
    end
    unchangedCatalog(path)

    local approved = {}
    for _, item in ipairs(writes) do approved[#approved + 1] = item.entry end
    local latestWrites, newlySkipped = prepare(catalog, approved)
    for _, skipped in ipairs(newlySkipped) do results[#results + 1] = skipped end
    unchangedCatalog(path)
    request(port, route .. "/claim", { catalog = path })
    if LrApplication.activeCatalog():getPath() == path then
        apply(catalog, latestWrites, results)
    else
        for _, item in ipairs(latestWrites) do
            results[#results + 1] = result(item.entry, "failed", "Lightroom changed catalogs before the write")
        end
    end

    local payload = { catalog = path, results = results }
    local reported = LrTasks.pcall(request, port, route .. "/finish", payload)
    if not reported then reported = LrTasks.pcall(request, port, route .. "/finish", payload) end
    local counts = { written = 0, skipped = 0, failed = 0 }
    for _, item in ipairs(results) do counts[item.status] = counts[item.status] + 1 end
    local summary = counts.written .. " updated · " .. counts.skipped .. " skipped · " .. counts.failed .. " failed"
    if not reported then
        summary = summary .. "\n\nImage Tagger did not receive these results. Check the Lightroom catalog before applying again."
    end
    LrDialogs.message(appName, summary, (not reported or counts.failed > 0) and "warning" or "info")
end

function geotagger.promptForBatch()
    local code = prompt("Apply Image Tagger batch", "Batch code from Image Tagger", "", "Review")
    if code then geotagger.applyBatch(prefs.port or defaultPort, code:match("^%s*(.-)%s*$")) end
end

return geotagger
