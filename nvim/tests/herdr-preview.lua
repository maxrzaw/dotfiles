-- Run from the repo root: nvim --headless -u NONE -l nvim/tests/herdr-preview.lua
vim.opt.rtp:prepend(vim.fn.getcwd() .. "/nvim")
local module = require("mzawisa.herdr")
vim.env.HC_TERMINAL_ID = nil
module.setup()
assert(vim.fn.exists(":HerdrPreview") == 0, "command must not exist outside a core terminal")

local notifications, calls = {}, {}
vim.notify = function(message, level)
    table.insert(notifications, { message = message, level = level })
end
vim.fn.executable = function(name)
    return name == "hc" and 1 or 0
end
vim.system = function(argv, options, callback)
    table.insert(calls, { argv = argv, options = options })
    callback({ code = 0, stderr = "" })
end
vim.env.HC_TERMINAL_ID = "t-preview-test"
module.setup()
assert(vim.fn.exists(":HerdrPreview") == 2)
vim.cmd("HerdrPreview")
assert(#calls == 0)
assert(notifications[#notifications].message:find("saved file"))

local dir = vim.fn.tempname()
vim.fn.mkdir(dir, "p")
local path = dir .. "/plan with spaces ' ü.md"
local file = assert(io.open(path, "w"))
file:write("# Saved version\n")
file:close()
local ok, err = pcall(function()
    vim.cmd.edit(vim.fn.fnameescape(path))
    vim.api.nvim_buf_set_lines(0, 0, -1, false, { "# Unsaved version" })
    vim.cmd("HerdrPreview")
    assert(#calls == 1)
    local argv = calls[1].argv
    assert(argv[1] == "hc" and argv[2] == "label" and argv[3] == "t-preview-test")
    assert(argv[4]:sub(1, 17) == "dotfiles.preview=")
    local request = vim.json.decode(argv[4]:sub(18))
    assert(request.v == 1 and request.path == vim.uv.fs_realpath(path) and request.id ~= "", vim.inspect(request))
    assert(calls[1].options.timeout == 5000)
    assert(vim.bo.modified, "command must not save the buffer")
    assert(vim.fn.readfile(path)[1] == "# Saved version")
    assert(notifications[#notifications].message:find("unsaved changes"))

    vim.cmd("HerdrPreview")
    local repeated = vim.json.decode(calls[2].argv[4]:sub(18))
    assert(repeated.id ~= request.id, "each explicit request needs a fresh nonce")

    vim.bo.buftype = "nofile"
    vim.cmd("HerdrPreview")
    assert(#calls == 2, "special buffers must be rejected")
    vim.bo.buftype = ""
    vim.bo.modified = false
    vim.fn.delete(path)
    vim.cmd("HerdrPreview")
    assert(#calls == 2, "missing files must be rejected")
end)
vim.fn.delete(dir, "rf")
if not ok then
    error(err)
end
print("HerdrPreview registration, saved-file validation, argv transport, nonces, and unsaved-buffer tests passed.")
