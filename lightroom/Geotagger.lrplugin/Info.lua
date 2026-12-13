return {
    LrSdkVersion = 14.0,
    LrSdkMinimumVersion = 11.0,
    LrToolkitIdentifier = "app.geotagger.lightroom",
    LrPluginName = "Geotagger",
    LrForceInitPlugin = true,
    URLHandler = "URLHandler.lua",
    VERSION = { major = 1, minor = 0, revision = 0, build = 1 },
    LrLibraryMenuItems = {
        { title = "Geotag selected photos", file = "SendSelection.lua", enabledWhen = "photosSelected" },
        { title = "Apply Geotagger batch", file = "ApplyBatch.lua" },
        { title = "Geotagger connection…", file = "Connection.lua" },
    },
}
