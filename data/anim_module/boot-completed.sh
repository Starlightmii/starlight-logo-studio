# Nothing to do after boot for the exported animation module: the bind mount is
# made at boot and lasts for the whole boot. Kept so the module has a valid
# post-fs-data companion and the manager does not warn about it.
exit 0