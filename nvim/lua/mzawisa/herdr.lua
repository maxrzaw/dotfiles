local M = {}

function M.setup()
    local terminal = vim.env.HC_TERMINAL_ID
    if not terminal or terminal == "" then
        return
    end

    vim.api.nvim_create_user_command("HerdrPreview", function()
        local path = vim.api.nvim_buf_get_name(0)
        if vim.bo.buftype ~= "" or path == "" then
            vim.notify("HerdrPreview: open a saved file first", vim.log.levels.WARN)
            return
        end
        path = vim.fn.fnamemodify(path, ":p")
        local stat = vim.uv.fs_stat(path)
        if not stat or stat.type ~= "file" then
            vim.notify("HerdrPreview: the file does not exist on disk", vim.log.levels.WARN)
            return
        end
        if vim.fn.executable("hc") ~= 1 then
            vim.notify("HerdrPreview: hc is not on PATH", vim.log.levels.ERROR)
            return
        end
        if vim.bo.modified then
            vim.notify("HerdrPreview: previewing the saved version; buffer has unsaved changes", vim.log.levels.WARN)
        end

        -- This core is local to Neovim, even when the desktop is on another machine.
        -- argv avoids shell quoting/injection, including spaces and Unicode paths.
        local request = vim.json.encode({
            v = 1,
            id = tostring(vim.uv.os_getpid()) .. "-" .. tostring(vim.uv.hrtime()),
            path = path,
        })
        local ok, err = pcall(vim.system, {
            "hc",
            "label",
            terminal,
            "dotfiles.preview=" .. request,
        }, { text = true, timeout = 5000 }, function(result)
            vim.schedule(function()
                if result.code ~= 0 then
                    vim.notify("HerdrPreview: " .. vim.trim(result.stderr or "request failed"), vim.log.levels.ERROR)
                else
                    vim.notify("Preview requested in the connected Herdr desktop's Files panel", vim.log.levels.INFO)
                end
            end)
        end)
        if not ok then
            vim.notify("HerdrPreview: " .. tostring(err), vim.log.levels.ERROR)
        end
    end, { desc = "Preview the saved file in Herdr's Files panel", force = true })
end

return M
