import {
  createCat,
  createCatWithBreedingProfile,
  createCatWithKittenProfile,
  deleteCat,
  getCat,
  listHomePreviewCats,
  listCats,
  updateCat,
} from "../services/cat-service.mjs";
import { getCurrentUserFromRequest } from "../services/auth-service.mjs";
import {
  createBreedingProfile,
  createCatParentLink,
  createKittenProfile,
  getBreedingProfile,
  getKittenProfile,
  listCatParentLinks,
  updateBreedingProfile,
  updateKittenProfile,
} from "../services/profile-service.mjs";
import { requireAdminMutationRole } from "../middleware/auth.mjs";
import { badRequest, methodNotAllowed, notFound } from "../utils/errors.mjs";
import { readJsonBody } from "../utils/request.mjs";
import { sendSuccess } from "../utils/response.mjs";

export async function routeCatsRequest(request, response, url, context) {
  const readOptions = await resolveCatReadOptions(request, context.config);
  if (url.pathname === "/cats/home-preview") {
    if (request.method !== "GET") throw methodNotAllowed();
    sendSuccess(response, { data: await listHomePreviewCats() });
    return;
  }
  const breedingProfileCatId = matchNestedCatId(url.pathname, "breeding-profile");
  if (breedingProfileCatId) {
    if (request.method === "GET") {
      sendSuccess(response, {
        data: await getBreedingProfile(breedingProfileCatId, readOptions),
      });
      return;
    }

    if (request.method === "POST") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        statusCode: 201,
        data: await createBreedingProfile(breedingProfileCatId, await readJsonBody(request)),
        message: "Breeding profile created",
      });
      return;
    }

    if (request.method === "PATCH") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        data: await updateBreedingProfile(breedingProfileCatId, await readJsonBody(request)),
        message: "Breeding profile updated",
      });
      return;
    }

    throw methodNotAllowed();
  }

  const kittenProfileCatId = matchNestedCatId(url.pathname, "kitten-profile");
  if (kittenProfileCatId) {
    if (request.method === "GET") {
      sendSuccess(response, {
        data: await getKittenProfile(kittenProfileCatId, readOptions),
      });
      return;
    }

    if (request.method === "POST") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        statusCode: 201,
        data: await createKittenProfile(kittenProfileCatId, await readJsonBody(request)),
        message: "Kitten profile created",
      });
      return;
    }

    if (request.method === "PATCH") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        data: await updateKittenProfile(kittenProfileCatId, await readJsonBody(request)),
        message: "Kitten profile updated",
      });
      return;
    }

    throw methodNotAllowed();
  }

  const parentLinksCatId = matchNestedCatId(url.pathname, "parent-links");
  if (parentLinksCatId) {
    if (request.method === "GET") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        data: await listCatParentLinks(parentLinksCatId),
      });
      return;
    }

    if (request.method === "POST") {
      const adminUser = await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        statusCode: 201,
        data: await createCatParentLink(parentLinksCatId, await readJsonBody(request), adminUser),
        message: "Parent cat link created",
      });
      return;
    }

    throw methodNotAllowed();
  }

  const id = matchCatId(url.pathname);

  if (url.pathname === "/cats/with-kitten-profile") {
    if (request.method === "POST") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        statusCode: 201,
        data: await createCatWithKittenProfile(await readJsonBody(request)),
        message: "Cat and kitten profile created",
      });
      return;
    }

    throw methodNotAllowed();
  }

  if (url.pathname === "/cats/with-breeding-profile") {
    if (request.method === "POST") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        statusCode: 201,
        data: await createCatWithBreedingProfile(await readJsonBody(request)),
        message: "Cat and breeding profile created",
      });
      return;
    }

    throw methodNotAllowed();
  }

  if (url.pathname === "/cats") {
    if (request.method === "GET") {
      const view = url.searchParams.get("view");
      if (view && view !== "card") throw badRequest("Unsupported cat list view");
      sendSuccess(response, {
        data: await listCats(url.searchParams, { ...readOptions, view: view || "legacy" }),
      });
      return;
    }

    if (request.method === "POST") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        statusCode: 201,
        data: await createCat(await readJsonBody(request)),
        message: "Cat created",
      });
      return;
    }

    throw methodNotAllowed();
  }

  if (id) {
    if (request.method === "GET") {
      const view = url.searchParams.get("view");
      if (view && view !== "manifest") throw badRequest("Unsupported cat detail view");
      sendSuccess(response, {
        data: await getCat(id, { ...readOptions, view: view || "legacy" }),
      });
      return;
    }

    if (request.method === "PATCH") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        data: await updateCat(id, await readJsonBody(request)),
        message: "Cat updated",
      });
      return;
    }

    if (request.method === "DELETE") {
      await requireAdminMutationRole(request, context.config);
      sendSuccess(response, {
        data: await deleteCat(id),
        message: "Cat deleted",
      });
      return;
    }

    throw methodNotAllowed();
  }

  throw notFound("Cat route not found");
}

async function resolveCatReadOptions(request, config) {
  const user = await getCurrentUserFromRequest(request, config);
  const canReadAdminCatData = Boolean(
    user?.roles.some((role) => role === "admin" || role === "keeper"),
  );
  return {
    includeHidden: canReadAdminCatData,
    includeDeleted: canReadAdminCatData,
    includeParentLinks: canReadAdminCatData,
  };
}

function matchCatId(pathname) {
  const match = pathname.match(/^\/cats\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function matchNestedCatId(pathname, nestedPath) {
  const match = pathname.match(new RegExp(`^/cats/([^/]+)/${nestedPath}$`));
  return match ? decodeURIComponent(match[1]) : null;
}
