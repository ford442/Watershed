# A WASM editor database is opt-in via pnpm native:compdb; host builds and
# lint:native still use build-host, without writing through that symlink.
if(NOT IS_SYMLINK "${DESTINATION}")
    execute_process(
        COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${SOURCE}" "${DESTINATION}"
        COMMAND_ERROR_IS_FATAL ANY
    )
endif()
