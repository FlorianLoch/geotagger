return {
    LrSdkVersion = 14.0,
    LrSdkMinimumVersion = 11.0,
    LrToolkitIdentifier = "app.geotagger.lightroom",
    LrPluginName = "GPS Recorder - Image Tagger",
    LrForceInitPlugin = true,
    URLHandler = "URLHandler.lua",
    VERSION = { major = 1, minor = 0, revision = 0, build = 1 },
    LrLibraryMenuItems = {
        { title = "Geotag selected photos", file = "SendSelection.lua", enabledWhen = "photosSelected" },
        { title = "Apply Image Tagger batch", file = "ApplyBatch.lua" },
        { title = "Image Tagger connection…", file = "Connection.lua" },
    },
}
