import { Outlet } from "react-router-dom";
import { initializeModels } from "@infinite-canvas/workbench/services/api/models/runtime";
import { createBrowserModels } from "@infinite-canvas/workbench/services/api/models/browser";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";
import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import UserLayout from "@infinite-canvas/workbench/layouts/user-layout";
import { navigationTools } from "./navigation";

// The standalone import route only needs the channel adapter.
initializeModels(createBrowserModels());

export function Component() {
    return (
        <NavigationContext.Provider value={navigationTools}>
            <AppProviders>
                <UserLayout>
                    <Outlet />
                </UserLayout>
            </AppProviders>
        </NavigationContext.Provider>
    );
}
