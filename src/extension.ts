import * as vscode from "vscode";

// Maximum number of automatically assigned colors
const MAX_COLORS = 32;

// Minimal interfaces for the VS Code Git extension API
interface GitRepository
{
	checkIgnore( paths: string[] ): Promise<Set<string>>;
}

interface GitAPI
{
	getRepository( uri: vscode.Uri ): GitRepository | null;
}

interface GitExtension
{
	readonly enabled: boolean;
	readonly onDidChangeEnablement: vscode.Event<boolean>;
	getAPI( version: 1 ): GitAPI;
}

// Match a workspace-relative path against a glob pattern
function MatchesGlob( path: string, pattern: string ): boolean
{
	// Escape regular expression characters, leaving glob characters available
	const escaped = pattern.replace( /[.+^${}()|[\]\\]/g, "\\$&" );

	// Convert glob wildcards into regular expression equivalents
	const expression = escaped
		.replace( /\*\*\//g, "\u0000" )
		.replace( /\*\*/g, "\u0001" )
		.replace( /\*/g, "[^/]*" )
		.replace( /\?/g, "[^/]" )
		.replace( /\u0000/g, "(?:.*/)?" )
		.replace( /\u0001/g, ".*" );

	// Require the entire path to match the pattern
	return new RegExp( `^${expression}$` ).test( path );
}

// Activate Zebra
export async function activate( context: vscode.ExtensionContext )
{
	// Copy the selected file names to the clipboard
	const CopyFilename = async ( uri?: vscode.Uri, resourceUris?: vscode.Uri[] ) =>
	{
		// The Command Palette and keybindings may pass no file, so use the active editor
		const single = uri ?? vscode.window.activeTextEditor?.document.uri;

		// Use all selected resources, falling back to the single resource
		const selectedUris = resourceUris?.length ? resourceUris : single ? [ single ] : [];

		// Leave the clipboard untouched when there is nothing to copy
		if( selectedUris.length === 0 )
		{
			return;
		}

		// Take each name, replacing control characters and line separators with "_"
		// so that a single name can never span several lines
		const filenames = selectedUris.map( ( selected ) =>
			( selected.path.split( "/" ).pop() ?? "" ).replace( /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, "_" ) );

		// Copy the names to the clipboard, one per line
		await vscode.env.clipboard.writeText( filenames.join( "\n" ) );
	};

	context.subscriptions.push(
		vscode.commands.registerCommand( "zebra.copyFilename", CopyFilename ),
		vscode.commands.registerCommand( "zebra.copyFilenames", CopyFilename )
	);

	// True while the offer awaits an answer, so that popups never stack up
	let offerPending = false;

	// Offer to add an example rule when Zebra has no rules, until the user answers
	async function OfferExample(): Promise<void>
	{
		// See where Zebra's folder rules are defined, if anywhere
		const rules = vscode.workspace.getConfiguration( "zebra" ).inspect( "folders" );

		// Do nothing if an offer is open, no workspace is open, the user already
		// answered, or rules exist in the user or workspace settings
		if( ( offerPending === true )
			|| ( vscode.workspace.workspaceFolders === undefined )
			|| ( vscode.workspace.workspaceFolders.length === 0 )
			|| ( context.globalState.get( "zebra.exampleOffered" ) === true )
			|| ( rules?.globalValue !== undefined )
			|| ( rules?.workspaceValue !== undefined ) )
		{
			return;
		}

		// Mark the offer as open
		offerPending = true;

		// Ask the user; the result is undefined if the popup is closed with X
		const choice = await vscode.window.showInformationMessage(
			"Zebra one-time setup: " +
			"color the workspace's 'src' folder as an example? " +
			"(See the README to add colors later.)",
			"Add example", "No thanks" );

		// The offer is no longer open
		offerPending = false;

		// Any answer, including closing the popup, means never ask again
		await context.globalState.update( "zebra.exampleOffered", true );

		// Write to the workspace settings only after the user accepts
		if( choice === "Add example" )
		{
			// The configuration listener sees this change and applies the color
			await vscode.workspace.getConfiguration( "zebra" ).update(
				"folders", { "src": "#8cb4d5" }, vscode.ConfigurationTarget.Workspace );
		}
	}

	// Read the folder-to-color dictionary
	let folders = vscode.workspace.getConfiguration( "zebra" ).get<Record<string, string>>( "folders", {} );

	// Map each configured hex color to one of Zebra's automatic theme color IDs
	let colorSlots = new Map<string, string>();

	// Create an event emitter to notify VS Code when decorations change
	const decorationChanged = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();

	// Keep the Git API optional so Zebra also works without Git
	let gitApi: GitAPI | undefined;

	// Cache ignore checks to avoid repeatedly invoking Git for the same resource
	const ignoredCache = new Map<string, Promise<boolean>>();

	// Look up the built-in Git extension without making it a dependency
	const gitExtension = vscode.extensions.getExtension<GitExtension>( "vscode.git" );

	if( gitExtension !== undefined )
	{
		// Initialize Git support without delaying Zebra's activation
		void ( async () =>
		{
			try
			{
				// Activate Git only when it is available
				const extension = gitExtension.isActive
					? gitExtension.exports
					: await gitExtension.activate();

				// Update the API whenever Git's enablement changes
				const UpdateGitApi = ( enabled: boolean ) =>
				{
					gitApi = undefined;

					if( enabled === true )
					{
						try
						{
							// Get the Git API only while Git is enabled
							gitApi = extension.getAPI( 1 );
						} catch
						{
							// Continue without Git if its API is unavailable
						}
					}

					// Refresh cached results and decorations
					ignoredCache.clear();
					decorationChanged.fire( undefined );
				};

				// Listen for Git being enabled or disabled
				context.subscriptions.push(
					extension.onDidChangeEnablement( UpdateGitApi )
				);

				// Set the initial API state
				UpdateGitApi( extension.enabled );
			} catch
			{
				// Continue normally when Git is unavailable or disabled
			}
		} )();
	}

	// Check whether Git considers a resource ignored
	async function IsGitIgnored( uri: vscode.Uri ): Promise<boolean>
	{
		// Do not check resources when Git is unavailable
		if( ( gitApi === undefined ) || ( uri.scheme !== "file" ) )
		{
			return false;
		}

		// Reuse the result when this resource has already been checked
		const cacheKey = uri.fsPath;
		const cached = ignoredCache.get( cacheKey );

		if( cached !== undefined )
		{
			return cached;
		}

		// Start the ignore check and cache its result
		const check = ( async () =>
		{
			try
			{
				// Find the repository containing this resource
				const repository = gitApi?.getRepository( uri );

				if( repository === null || repository === undefined )
				{
					return false;
				}

				// Ask Git whether the resource is ignored
				const ignored = await repository.checkIgnore( [ uri.fsPath ] );

				return ignored.has( uri.fsPath );
			} catch
			{
				// Do not interfere with Zebra when Git cannot check the resource
				return false;
			}
		} )();

		ignoredCache.set( cacheKey, check );

		return check;
	}

	// Invalidate cached results when a .gitignore file changes
	const ignoreWatcher = vscode.workspace.createFileSystemWatcher( "**/.gitignore" );

	context.subscriptions.push(
		ignoreWatcher,
		ignoreWatcher.onDidChange( () => ignoredCache.clear() ),
		ignoreWatcher.onDidCreate( () => ignoredCache.clear() ),
		ignoreWatcher.onDidDelete( () => ignoredCache.clear() )
	);

	// Update the automatic theme color slots from the current configuration
	async function UpdateColorSlots(): Promise<void>
	{
		// There is nowhere to store workspace-specific colors without a workspace
		if( ( vscode.workspace.workspaceFolders === undefined )
			|| ( vscode.workspace.workspaceFolders.length === 0 ) )
		{
			return;
		}

		// Create a new map for the current set of automatic slots
		const nextSlots = new Map<string, string>();

		// Collect the automatic theme color customizations Zebra needs
		const zebraColors: Record<string, string> = {};

		// Assign an automatic slot to each distinct configured hex color
		for( const value of Object.values( folders ) )
		{
			// Ignore values that are not direct six-digit hex colors
			if( /^#[0-9A-Fa-f]{6}$/.test( value ) === false )
			{
				continue;
			}

			// Normalize the hex value so differently cased values share one slot
			const normalizedHex = value.toUpperCase();

			// Reuse the slot if this color has already been assigned
			if( nextSlots.has( normalizedHex ) === true )
			{
				continue;
			}

			// Stop if all available automatic slots have been assigned
			if( nextSlots.size >= MAX_COLORS )
			{
				console.warn( `Zebra supports a maximum of ${MAX_COLORS} automatic colors` );
				break;
			}

			// Create the next automatic theme color ID
			const slotId = `zebra.auto${nextSlots.size + 1}`;

			// Associate the hex value with its automatic theme color ID
			nextSlots.set( normalizedHex, slotId );

			// Prepare the corresponding Workbench color customization
			zebraColors[ slotId ] = normalizedHex;
		}

		// Get the Workbench configuration
		const workbenchConfig = vscode.workspace.getConfiguration( "workbench" );

		// Inspect the existing color customizations at every level
		const inspected = workbenchConfig.inspect<Record<string, unknown>>( "colorCustomizations" );

		// See where Zebra's folder rules are defined
		const rules = vscode.workspace.getConfiguration( "zebra" ).inspect( "folders" );

		// Use the workspace settings only if the workspace has its own rules
		const useWorkspace = rules?.workspaceValue !== undefined;

		// Preserve the customizations already present at the chosen level
		const existing = ( useWorkspace ? inspected?.workspaceValue : inspected?.globalValue ) ?? {};

		// Remove leftover automatic colors from the workspace, as they override the user's
		if( ( useWorkspace === false )
			&& ( inspected?.workspaceValue !== undefined ) )
		{
			// List the workspace's color customizations
			const entries = Object.entries( inspected.workspaceValue );

			// Keep everything except Zebra's automatic slots
			const kept = entries.filter( ( [ key ] ) => /^zebra\.auto\d+$/.test( key ) === false );

			// Write only if something was actually removed
			if( kept.length !== entries.length )
			{
				try
				{
					// Remove the whole setting if nothing is left in it
					await workbenchConfig.update( "colorCustomizations",
						( kept.length > 0 ) ? Object.fromEntries( kept ) : undefined, vscode.ConfigurationTarget.Workspace );
				} catch( error )
				{
					// Report the problem and carry on
					console.error( "Zebra could not remove leftover colors:", error );
				}
			}
		}

		// Create a separate object so the original settings are not modified
		const updated: Record<string, unknown> = { ...existing };

		// Remove the previous Zebra automatic color assignments
		for( let i = 1; i <= MAX_COLORS; i++ )
		{
			delete updated[ `zebra.auto${i}` ];
		}

		// Add the current Zebra automatic color assignments
		Object.assign( updated, zebraColors );

		// Check whether the customizations have actually changed
		const changed = JSON.stringify( existing ) !== JSON.stringify( updated );

		// Avoid creating an empty workbench.colorCustomizations setting
		if( changed === false )
		{
			colorSlots = nextSlots;
			decorationChanged.fire( undefined );
			return;
		}

		try
		{
			// Save the automatic color assignments alongside the rules that need them
			await workbenchConfig.update( "colorCustomizations", updated,
				useWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global );

			// Make the new automatic slot assignments available to the decoration provider
			colorSlots = nextSlots;

			// Tell VS Code to request the decorations again
			decorationChanged.fire( undefined );

			// Log the assigned colors for diagnostics
			if( context.extensionMode === vscode.ExtensionMode.Development )
			{
				console.log( "Zebra automatic color slots:", Object.fromEntries( colorSlots ) );
				console.log( "Zebra color customizations:", zebraColors );
			}
		} catch( error )
		{
			// Report an error if the workspace settings could not be updated
			console.error( "Zebra could not update Workbench color customizations:", error );
		}
	}

	// Create the file decoration provider
	const provider: vscode.FileDecorationProvider = {
		// Expose the event so VS Code can listen for decoration changes
		onDidChangeFileDecorations: decorationChanged.event,

		// Provide a decoration for a file or folder
		async provideFileDecoration( uri: vscode.Uri ): Promise<vscode.FileDecoration | undefined>
		{
			// Find the workspace folder containing this resource
			const workspaceFolder = vscode.workspace.getWorkspaceFolder( uri );

			// Ignore resources outside the workspace
			if( workspaceFolder === undefined )
			{
				return undefined;
			}

			// Get the path relative to the workspace root
			const relativePath = vscode.workspace.asRelativePath( uri, false )
				.replace( /\\/g, "/" )
				.replace( /^\.\/+/, "" )
				.replace( /\/+$/, "" );

			// Keep track of the best matching color rule
			let bestColor: string | undefined;
			let bestScore = -1;

			// Determine whether the resource is a file when a glob rule needs it
			let isFile: boolean | undefined;

			// Check every configured folder, path, and glob pattern
			for( const [ key, value ] of Object.entries( folders ) )
			{
				// Normalize the configured path
				const folderPath = key.replace( /\\/g, "/" ).replace( /^\/+|\/+$/g, "" );

				// Ignore empty configuration keys
				if( folderPath === "" )
				{
					continue;
				}

				// Ignore values that are neither hex colors nor manual color IDs
				if( ( /^#[0-9A-Fa-f]{6}$/.test( value ) === false )
					&& ( /^zebra\.color([1-9]|[12][0-9]|3[0-2])$/.test( value ) === false ) )
				{
					continue;
				}

				// Check whether this is a glob pattern
				if( /[*?]/.test( folderPath ) === true )
				{
					// Ignore the rule if its pattern does not match
					if( MatchesGlob( relativePath, folderPath ) === false )
					{
						continue;
					}

					// Check the resource type only when a glob pattern matches
					if( isFile === undefined )
					{
						try
						{
							// Determine whether the resource is a file
							const stat = await vscode.workspace.fs.stat( uri );
							isFile = ( stat.type & vscode.FileType.File ) === vscode.FileType.File;
						} catch
						{
							// Treat inaccessible resources as non-files
							isFile = false;
						}
					}

					// Glob patterns apply only to files
					if( isFile === false )
					{
						continue;
					}

					// Count literal characters to determine pattern specificity
					const score = 100000 + folderPath.replace( /[*?]/g, "" ).length;

					// Keep the most specific matching rule
					if( score > bestScore )
					{
						bestScore = score;
						bestColor = value;
					}
				} else if( folderPath.includes( "/" ) === true )
				{
					// Match the exact path and all its descendants
					if( ( relativePath === folderPath )
						|| ( relativePath.startsWith( folderPath + "/" ) === true ) )
					{
						// Prefer the longest matching path
						const score = 100000 + folderPath.length;

						// Keep the most specific matching rule
						if( score > bestScore )
						{
							bestScore = score;
							bestColor = value;
						}
					}
				} else
				{
					// Match a folder name anywhere in the relative path
					if( relativePath.split( "/" ).includes( folderPath ) === true )
					{
						// Folder-name matches have lower priority than full paths
						if( bestScore < 1 )
						{
							bestScore = 1;
							bestColor = value;
						}
					}
				}
			}

			// Return no decoration if there is no matching color rule
			if( bestColor === undefined )
			{
				return undefined;
			}

			// Leave Git-ignored resources to VS Code's own decorations
			if( await IsGitIgnored( uri ) === true )
			{
				return undefined;
			}

			// Use a manual theme color ID directly when one was configured
			const manualSlot = /^zebra\.color([1-9]|[12][0-9]|3[0-2])$/.test( bestColor )
				? bestColor
				: undefined;

			// Otherwise, find the automatic slot assigned to the hex color
			const automaticSlot = /^#[0-9A-Fa-f]{6}$/.test( bestColor )
				? colorSlots.get( bestColor.toUpperCase() )
				: undefined;

			// Select the appropriate theme color ID
			const slotId = manualSlot ?? automaticSlot;

			// Return no decoration if the color has no available slot
			if( slotId === undefined )
			{
				return undefined;
			}

			// Return the decoration using the selected theme color
			return new vscode.FileDecoration( undefined, undefined, new vscode.ThemeColor( slotId ) );
		}
	};

	// Register the provider with VS Code
	context.subscriptions.push( vscode.window.registerFileDecorationProvider( provider ) );

	// Listen for changes to Zebra's folder settings
	context.subscriptions.push( vscode.workspace.onDidChangeConfiguration( ( event ) =>
	{
		// Ignore configuration changes unrelated to Zebra's folders
		if( event.affectsConfiguration( "zebra.folders" ) === false )
		{
			return;
		}

		// Read the updated Zebra configuration
		const updatedConfig = vscode.workspace.getConfiguration( "zebra" );
		folders = updatedConfig.get<Record<string, string>>( "folders", {} );

		// Reassign the theme color slots
		void UpdateColorSlots();
	} ) );

	// Refresh Zebra when folders are added to or removed from the workspace
	context.subscriptions.push( vscode.workspace.onDidChangeWorkspaceFolders( () =>
	{
		// Read the current folder rules
		folders = vscode.workspace.getConfiguration( "zebra" ).get<Record<string, string>>( "folders", {} );

		// Reassign the theme color slots
		void UpdateColorSlots();

		// Offer the example if there are no rules and it was never offered
		void OfferExample();
	} ) );

	// Refresh folder decorations when workspace trust is granted
	context.subscriptions.push( vscode.workspace.onDidGrantWorkspaceTrust( () =>
	{
		// Read the current Zebra configuration
		const updatedConfig = vscode.workspace.getConfiguration( "zebra" );
		folders = updatedConfig.get<Record<string, string>>( "folders", {} );

		// Reassign the theme color slots
		void UpdateColorSlots();
	} ) );

	// Register the event emitter for automatic cleanup
	context.subscriptions.push( decorationChanged );

	// Assign the initial theme color slots
	await UpdateColorSlots();

	// Offer the example without waiting, so activation is not held up
	void OfferExample();
}

// Deactivate Zebra
export function deactivate() { }
